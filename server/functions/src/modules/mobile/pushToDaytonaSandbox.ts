// functions/src/pushToDaytonaSandbox.ts
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Daytona } from "@daytona/sdk";

if (!getApps().length) {
  initializeApp();
}

const db = getFirestore();
const SNAPSHOT_INLINE_LIMIT = 200_000;

export const pushToDaytonaSandbox = onCall(
  {
    secrets: ["DAYTONA_API_KEY"],
    timeoutSeconds: 180,
    memory: "512MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in required.");
    }

    const {
      submissionId,
      blockId,
      nestedKey,
      isNestedCodeData,
      template,
      files,
      commitMessage,
    } = request.data as {
      submissionId: string;
      blockId: string;
      nestedKey?: string;
      isNestedCodeData?: boolean;
      template: string;
      files: Record<string, string>;
      commitMessage?: string;
    };

    if (!submissionId || !blockId || !files || typeof files !== "object") {
      throw new HttpsError(
        "invalid-argument",
        "Missing submissionId, blockId, or files.",
      );
    }

    const subRef = db.collection("learner_submissions").doc(submissionId);
    const subSnap = await subRef.get();

    if (!subSnap.exists) {
      throw new HttpsError("not-found", "Submission record not found.");
    }

    const subData = subSnap.data()!;
    const callerUid = request.auth.uid;
    const isOwner =
      subData.authUid === callerUid || subData.learnerId === callerUid;
    const isStaff = ["admin", "facilitator", "assessor", "moderator"].includes(
      String(request.auth.token?.role || "").toLowerCase(),
    );

    if (!isOwner && !isStaff) {
      throw new HttpsError(
        "permission-denied",
        "You do not have access to modify this submission.",
      );
    }

    const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY });
    const sandboxKey = nestedKey ? `${blockId}_${nestedKey}` : blockId;
    const existingSandboxId = subData.daytonaSandboxes?.[sandboxKey];

    // 1. Resume existing sandbox or fall back to creating a fresh one
    let sandbox;
    if (existingSandboxId) {
      try {
        sandbox = await daytona.get(existingSandboxId);
        await sandbox.start();
      } catch {
        sandbox = undefined;
      }
    }

    if (!sandbox) {
      sandbox = await daytona.create({
        snapshot: "codetribe-fullstack",
        autoStopInterval: 5, // Stop after 5 mins idle
        autoArchiveInterval: 60, // Move disk to low-cost archive after 1 hr stopped
      });
    }

    // 2. Normalize & batch-upload all source files in a single request
    const cleanFiles: Record<string, string> = {};
    const uploadBatch: Array<{ source: Buffer; destination: string }> = [];

    for (const [rawPath, content] of Object.entries(files)) {
      if (typeof content !== "string") continue;
      const normalizedPath =
        "/" + rawPath.replace(/^\/+/, "").replace(/\/+/g, "/");
      cleanFiles[normalizedPath] = content;
      uploadBatch.push({
        source: Buffer.from(content, "utf-8"),
        destination: `/workspace${normalizedPath}`,
      });
    }

    if (uploadBatch.length > 0) {
      await sandbox.fs.uploadFiles(uploadBatch);
    }

    // 3. Safely stage & commit changes in Git (preventing shell expansion)
    const safeCommitMsg = (commitMessage || "Mobile push")
      .replace(/[\r\n]+/g, " ")
      .replace(/'/g, "'\\''")
      .slice(0, 120);

    await sandbox.process.executeCommand(
      `[ -d .git ] || git init -b main`,
      "/workspace",
    );
    await sandbox.git.add("/workspace", ["."]);
    const gitRes = await sandbox.process.executeCommand(
      `git config user.email 'learner@mlab.co.za' && git config user.name 'Learner' && git commit -m '${safeCommitMsg}' || true`,
      "/workspace",
    );

    // 4. Execute stack-specific build/run command & retrieve preview link if applicable
    let outputLog = "";
    let previewLink: { url: string; token?: string } | null = null;

    if (template === "python") {
      const res = await sandbox.process.executeCommand(
        "python3 main.py",
        "/workspace",
      );
      outputLog = res.result || "";
    } else if (template === "node") {
      const res = await sandbox.process.executeCommand(
        "node index.js",
        "/workspace",
      );
      outputLog = res.result || "";
    } else if (template === "vite-react") {
      const buildRes = await sandbox.process.executeCommand(
        "npm install --prefer-offline --no-audit --no-fund && npm run build",
        "/workspace",
      );
      outputLog = buildRes.result || "";

      if (buildRes.exitCode === 0) {
        await sandbox.process.executeCommand(
          "pkill -f 'vite preview' || true; nohup npx vite preview --port 4173 --host 0.0.0.0 > /tmp/vite.log 2>&1 &",
          "/workspace",
        );
        previewLink = await sandbox.getPreviewLink(4173);
      }
    } else {
      const res = await sandbox.process.executeCommand(
        "npm install --prefer-offline --no-audit --no-fund && npm run build",
        "/workspace",
      );
      outputLog = res.result || "";
    }

    // 5. Extract dependencies & format snapshot identically to web saveCodeSnapshot()
    let dependencies: Record<string, string> = {};
    if (cleanFiles["/package.json"]) {
      try {
        dependencies =
          JSON.parse(cleanFiles["/package.json"]).dependencies || {};
      } catch {}
    }

    const serialized = JSON.stringify(cleanFiles);
    const nowIso = new Date().toISOString();
    let codePayload: Record<string, any>;

    if (serialized.length > SNAPSHOT_INLINE_LIMIT) {
      const storagePath = `code_snapshots/${submissionId}/${sandboxKey}.json`;
      await getStorage()
        .bucket()
        .file(storagePath)
        .save(serialized, { contentType: "application/json" });
      codePayload = { storagePath, dependencies, lastSavedAt: nowIso };
    } else {
      codePayload = { snapshot: serialized, dependencies, lastSavedAt: nowIso };
    }

    // 6. Persist to the exact Firestore field expected by web AssessmentPlayer
    let firestoreFieldPath = `answers.${blockId}`;
    if (nestedKey) {
      firestoreFieldPath = `answers.${blockId}.${nestedKey}.codeData`;
    } else if (isNestedCodeData) {
      firestoreFieldPath = `answers.${blockId}.codeData`;
    }

    await subRef.update({
      [firestoreFieldPath]: codePayload,
      [`daytonaSandboxes.${sandboxKey}`]: sandbox.id,
      lastSavedAt: nowIso,
    });

    return {
      sandboxId: sandbox.id,
      lastSavedAt: nowIso,
      previewUrl: previewLink?.url || null,
      previewToken: previewLink?.token || null,
      output: `${gitRes.result || ""}\n${outputLog}`.trim(),
    };
  },
);
