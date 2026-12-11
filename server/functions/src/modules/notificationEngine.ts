// functions/src/modules/notificationEngine.ts
import * as admin from "firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { defineSecret } from "firebase-functions/params";
import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import {
  CallableRequest,
  HttpsError,
  onCall,
} from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import OpenAI from "openai";

import {
  buildMlabEmailHtml,
  buildMlabEmailPlainText,
  EmailTemplateParams,
  sendMailgunEmail,
} from "../utils/emailBuilder";

if (!admin.apps.length) {
  admin.initializeApp();
}

const mailgunSecret = defineSecret("MAILGUN_API_KEY");
const openAISecret = defineSecret("OPENAI_API_KEY");

const APP_URL =
  process.env.FUNCTIONS_EMULATOR === "true"
    ? "http://localhost:5173"
    : "https://mlabassessmentcenter.web.app";

// ============================================================================
// TYPES & DEEP-LINK CONTRACT
// ============================================================================

export type MobileNotificationRoute =
  | "/(tabs)"
  | "/classes"
  | "/learning-hub"
  | "/coaching-schedule"
  | "/workplace-logbook"
  | "/workplace-log-form"
  | "/attendance-history"
  | "/leave-requests"
  | "/community"
  | "/portfolio"
  | "/notifications"
  | "/scanner"
  | "/support";

export type NotificationTagTone =
  "highlight" | "success" | "danger" | "warning" | "info" | "neutral";

export type NotificationHighlightType =
  | "mention"
  | "dm"
  | "message"
  | "approved"
  | "rejected"
  | "declined"
  | "assigned"
  | "scheduled"
  | "competent"
  | "nyc"
  | "content_timeline"
  | "workplace_log"
  | "coaching"
  | "curriculum"
  | "credential"
  | "attendance"
  | "broadcast";

export interface NotificationTargetMeta {
  route: MobileNotificationRoute;
  routeParams?: Record<string, string | undefined | null>;
  webLink: string;
  tagLabel: string;
  tagTone: NotificationTagTone;
  highlightId?: string | null;
  highlightType?: NotificationHighlightType;
  highlightTag?: string | null;
  isHighlighted?: boolean;
  threadId?: string;
}

export interface LearnerDispatchInput extends NotificationTargetMeta {
  learnerIdOrUid: string;
  type: string;
  title: string;
  body: string;
  preferenceCategory?:
    | "communityMessages"
    | "communityChannels"
    | "academicAlerts"
    | "attendanceAlerts"
    | "workplaceLogs"
    | "always";
  sendPush?: boolean;
  extraFirestoreFields?: Record<string, unknown>;
}

export interface StaffDispatchInput {
  staffUid: string;
  type: string;
  title: string;
  body: string;
  webLink: string;
  tagLabel: string;
  tagTone: NotificationTagTone;
  highlightId?: string | null;
  highlightType?: NotificationHighlightType;
  extraFirestoreFields?: Record<string, unknown>;
}

export interface ResolvedRecipient {
  authUid: string | null;
  learnerDocId: string | null;
  learnerDocRef: FirebaseFirestore.DocumentReference | null;
  userDocRef: FirebaseFirestore.DocumentReference | null;
  fcmToken: string | null;
  email: string | null;
  fullName: string;
  campusId: string | null;
  cohortId: string | null;
  preferences: Record<string, any>;
}

interface InvitePayload {
  assessmentId: string;
  title: string;
  scheduledDate: string;
  timeLimit: number;
  cohortIds: string[];
  platformLink: string;
  moduleType?: string;
  assessmentType?: string;
  moduleNumber?: string;
  qualificationTitle?: string;
}

// ============================================================================
// CORE UTILITIES & ZERO-TRUST DISPATCH HELPERS
// ============================================================================

const isValidEmail = (email?: string | null): email is string => {
  if (!email || typeof email !== "string") return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
};

export const toAbsoluteWebUrl = (relativeOrAbsolute: string): string => {
  if (!relativeOrAbsolute) return APP_URL;
  if (/^https?:\/\//i.test(relativeOrAbsolute)) return relativeOrAbsolute;
  return `${APP_URL}${relativeOrAbsolute.startsWith("/") ? "" : "/"}${relativeOrAbsolute}`;
};

export const stripHtmlToPlain = (html?: string | null): string => {
  if (!html) return "";
  return String(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/(&nbsp;|\u00A0)/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
};

const sanitizeEmailRichHtml = (html?: string | null): string => {
  if (!html) return "";
  return String(html)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+='[^']*'/gi, "")
    .trim();
};

const stripUndefinedFields = (
  obj?: Record<string, unknown>,
): Record<string, unknown> => {
  if (!obj) return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
};

export const toFcmStringData = (
  raw: Record<string, unknown>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : String(v);
  }
  return out;
};

const isDeadTokenError = (err: any): boolean => {
  const code = String(err?.code || err?.errorInfo?.code || "");
  return (
    code === "messaging/registration-token-not-registered" ||
    code === "messaging/invalid-registration-token"
  );
};

const pruneStaleToken = async (
  recipient: ResolvedRecipient,
  badToken: string,
) => {
  const tasks: Promise<unknown>[] = [];
  if (recipient.learnerDocRef) {
    tasks.push(
      recipient.learnerDocRef
        .get()
        .then((snap) => {
          if (snap.exists && snap.data()?.fcmToken === badToken) {
            return recipient.learnerDocRef!.update({
              fcmToken: FieldValue.delete(),
              fcmTokenPrunedAt: new Date().toISOString(),
            });
          }
          return null;
        })
        .catch(() => null),
    );
  }
  if (recipient.userDocRef) {
    tasks.push(
      recipient.userDocRef
        .get()
        .then((snap) => {
          if (snap.exists && snap.data()?.fcmToken === badToken) {
            return recipient.userDocRef!.update({
              fcmToken: FieldValue.delete(),
              fcmTokenPrunedAt: new Date().toISOString(),
            });
          }
          return null;
        })
        .catch(() => null),
    );
  }
  await Promise.allSettled(tasks);
};

export async function resolveLearnerRecipient(
  rawIdentifier: string,
): Promise<ResolvedRecipient | null> {
  const cleanRaw = String(rawIdentifier || "").trim();
  if (!cleanRaw) return null;

  const db = admin.firestore();
  const strippedId = cleanRaw.includes("_")
    ? cleanRaw.split("_").slice(1).join("_")
    : cleanRaw;

  let learnerSnap: FirebaseFirestore.DocumentSnapshot | null = null;
  let userSnap: FirebaseFirestore.DocumentSnapshot | null = null;

  const directLearner = await db.collection("learners").doc(strippedId).get();
  if (directLearner.exists) {
    learnerSnap = directLearner;
  } else {
    const [byAuthUid, byIdNumber, directUser] = await Promise.all([
      db.collection("learners").where("authUid", "==", cleanRaw).limit(1).get(),
      db
        .collection("learners")
        .where("idNumber", "==", strippedId)
        .limit(1)
        .get(),
      db.collection("users").doc(cleanRaw).get(),
    ]);

    if (!byAuthUid.empty) learnerSnap = byAuthUid.docs[0];
    else if (!byIdNumber.empty) learnerSnap = byIdNumber.docs[0];

    if (directUser.exists) userSnap = directUser;
  }

  const learnerData = learnerSnap?.exists ? learnerSnap.data() || {} : {};
  const authUid =
    String(
      learnerData.authUid || (userSnap?.exists ? userSnap.id : "") || "",
    ).trim() || null;

  if (authUid && (!userSnap || !userSnap.exists)) {
    const fetchedUser = await db.collection("users").doc(authUid).get();
    if (fetchedUser.exists) userSnap = fetchedUser;
  }

  if (!learnerSnap?.exists && !userSnap?.exists) return null;

  const userData = userSnap?.exists ? userSnap.data() || {} : {};
  const fcmToken =
    (typeof learnerData.fcmToken === "string" && learnerData.fcmToken.trim()) ||
    (typeof userData.fcmToken === "string" && userData.fcmToken.trim()) ||
    null;

  let resolvedEmail: string | null =
    learnerData.email ||
    learnerData.demographics?.learnerEmailAddress ||
    userData.email ||
    null;

  if (!resolvedEmail && learnerSnap?.id) {
    const enrolSnap = await db
      .collection("enrollments")
      .where("learnerId", "==", learnerSnap.id)
      .limit(1)
      .get();
    if (!enrolSnap.empty) {
      const eData = enrolSnap.docs[0].data();
      resolvedEmail =
        eData.email || eData.demographics?.learnerEmailAddress || null;
    }
  }

  return {
    authUid,
    learnerDocId: learnerSnap?.exists ? learnerSnap.id : null,
    learnerDocRef: learnerSnap?.exists ? learnerSnap.ref : null,
    userDocRef: userSnap?.exists ? userSnap.ref : null,
    fcmToken,
    email: resolvedEmail ? String(resolvedEmail).trim().toLowerCase() : null,
    fullName: String(
      learnerData.fullName || userData.fullName || "Learner",
    ).trim(),
    campusId: learnerData.campusId ? String(learnerData.campusId).trim() : null,
    cohortId: learnerData.cohortId ? String(learnerData.cohortId).trim() : null,
    preferences:
      userData.notificationPreferences ||
      learnerData.notificationPreferences ||
      {},
  };
}

const isPushAllowedByPrefs = (
  prefs: Record<string, any>,
  category: LearnerDispatchInput["preferenceCategory"] = "always",
): boolean => {
  if (prefs.masterPush === false) return false;
  if (!category || category === "always") return true;
  return prefs[category] !== false;
};

export const buildPlatformFcmBase = (params: {
  title: string;
  body: string;
  webLink: string;
  dataPayload: Record<string, string>;
  threadId?: string;
  isHighlighted?: boolean;
}) => {
  const fullWebUrl = toAbsoluteWebUrl(params.webLink);
  const vibration = params.isHighlighted
    ? [0, 500, 200, 500]
    : [0, 250, 150, 250];

  return {
    notification: {
      title: params.title,
      body: params.body,
    },
    android: {
      priority: "high" as const,
      notification: {
        sound: "default",
        channelId: "default",
        vibrateTimingsMillis: vibration,
        defaultVibrateTimings: false,
        ...(params.threadId ? { tag: params.threadId } : {}),
      },
    },
    apns: {
      headers: {
        "apns-push-type": "alert",
        "apns-priority": "10",
      },
      payload: {
        aps: {
          sound: "default",
          badge: 1,
          ...(params.threadId ? { "thread-id": params.threadId } : {}),
        },
      },
    },
    webpush: {
      notification: {
        title: params.title,
        body: params.body,
        icon: "/logo192.png",
        badge: "/badge.png",
        requireInteraction: Boolean(params.isHighlighted),
        data: {
          ...params.dataPayload,
          link: fullWebUrl,
        },
      },
      fcmOptions: {
        link: fullWebUrl,
      },
    },
    data: params.dataPayload,
  };
};

export async function dispatchLearnerNotification(
  input: LearnerDispatchInput,
): Promise<{ notifId: string | null; pushed: boolean }> {
  const recipient = await resolveLearnerRecipient(input.learnerIdOrUid);
  if (!recipient) return { notifId: null, pushed: false };

  const db = admin.firestore();
  const primaryRecipientId = recipient.authUid || recipient.learnerDocId!;
  const notifRef = db.collection("notifications").doc();

  const cleanParams: Record<string, string> = {};
  if (input.routeParams) {
    for (const [k, v] of Object.entries(input.routeParams)) {
      if (v !== undefined && v !== null && String(v).trim() !== "") {
        cleanParams[k] = String(v).trim();
      }
    }
  }

  const highlightId = input.highlightId ? String(input.highlightId).trim() : "";
  const highlightTag = input.highlightTag
    ? String(input.highlightTag).trim()
    : "";
  const highlightType = input.highlightType || "broadcast";
  const isHighlighted = Boolean(
    input.isHighlighted ?? Boolean(highlightId || highlightTag),
  );

  if (highlightId && !cleanParams.highlightId) {
    cleanParams.highlightId = highlightId;
  }
  if (highlightType && !cleanParams.highlightType) {
    cleanParams.highlightType = highlightType;
  }
  if (highlightTag && !cleanParams.highlightTag) {
    cleanParams.highlightTag = highlightTag;
  }

  const notifDoc: Record<string, unknown> = {
    id: notifRef.id,
    userId: primaryRecipientId,
    recipientId: primaryRecipientId,
    authUid: recipient.authUid,
    learnerId: recipient.learnerDocId,
    type: input.type,
    title: input.title,
    message: input.body,
    route: input.route,
    routeParams: cleanParams,
    link: input.webLink,
    webLink: input.webLink,
    tagLabel: input.tagLabel,
    tagTone: input.tagTone,
    highlightId: highlightId || null,
    highlightType,
    highlightTag: highlightTag || null,
    isHighlighted,
    read: false,
    isRead: false,
    _dispatchedByServer: true,
    createdAt: FieldValue.serverTimestamp(),
    timestamp: FieldValue.serverTimestamp(),
    ...stripUndefinedFields(input.extraFirestoreFields),
  };

  const batch = db.batch();
  batch.set(notifRef, notifDoc);

  if (recipient.authUid) {
    batch.set(
      db
        .collection("users")
        .doc(recipient.authUid)
        .collection("notifications")
        .doc(notifRef.id),
      notifDoc,
    );
  }
  await batch.commit();

  if (input.sendPush === false) {
    return { notifId: notifRef.id, pushed: false };
  }

  if (!isPushAllowedByPrefs(recipient.preferences, input.preferenceCategory)) {
    return { notifId: notifRef.id, pushed: false };
  }

  const fcmData = toFcmStringData({
    notifId: notifRef.id,
    type: input.type,
    route: input.route,
    webLink: input.webLink,
    tagLabel: input.tagLabel,
    tagTone: input.tagTone,
    highlightId,
    highlightType,
    highlightTag,
    isHighlighted: isHighlighted ? "true" : "false",
    ...cleanParams,
  });

  const baseMessage = buildPlatformFcmBase({
    title: input.title,
    body: input.body,
    webLink: input.webLink,
    dataPayload: fcmData,
    threadId: input.threadId || `${input.type}_${primaryRecipientId}`,
    isHighlighted,
  });

  let pushed = false;

  if (recipient.fcmToken) {
    try {
      await admin.messaging().send({
        token: recipient.fcmToken,
        ...baseMessage,
      });
      pushed = true;
    } catch (err: any) {
      if (isDeadTokenError(err)) {
        await pruneStaleToken(recipient, recipient.fcmToken);
      } else {
        logger.warn(
          `[NotificationEngine] Direct token send failed for ${primaryRecipientId}:`,
          err?.message,
        );
      }
    }
  } else if (recipient.authUid) {
    const cond = `'${recipient.authUid}_prod' in topics || '${recipient.authUid}_beta' in topics`;
    await admin
      .messaging()
      .send({ condition: cond, ...baseMessage })
      .then(() => {
        pushed = true;
      })
      .catch(() => null);
  }

  if (recipient.authUid) {
    await admin
      .messaging()
      .send({
        topic: `web_${recipient.authUid}`,
        notification: baseMessage.notification,
        webpush: baseMessage.webpush,
        data: fcmData,
      })
      .catch(() => null);
  }

  return { notifId: notifRef.id, pushed };
}

export async function dispatchBulkLearnerNotifications(
  learnerIdsOrUids: string[],
  buildPayload: (
    recipient: ResolvedRecipient,
  ) => Omit<LearnerDispatchInput, "learnerIdOrUid"> | null,
): Promise<{ written: number; pushed: number }> {
  const uniqueIds = Array.from(
    new Set(
      learnerIdsOrUids.map((id) => String(id || "").trim()).filter(Boolean),
    ),
  );
  if (uniqueIds.length === 0) return { written: 0, pushed: 0 };

  const resolvedList = (
    await Promise.all(uniqueIds.map((id) => resolveLearnerRecipient(id)))
  ).filter((r): r is ResolvedRecipient => r !== null);

  if (resolvedList.length === 0) return { written: 0, pushed: 0 };

  const db = admin.firestore();
  let batch = db.batch();
  let opCount = 0;
  let written = 0;
  const batchCommits: Promise<unknown>[] = [];

  const directMessages: Array<{
    recipient: ResolvedRecipient;
    token: string;
    message: admin.messaging.TokenMessage;
  }> = [];
  const fallbackTopicCalls: Promise<unknown>[] = [];

  for (const recipient of resolvedList) {
    const spec = buildPayload(recipient);
    if (!spec) continue;

    const primaryRecipientId = recipient.authUid || recipient.learnerDocId!;
    const notifRef = db.collection("notifications").doc();

    const cleanParams: Record<string, string> = {};
    if (spec.routeParams) {
      for (const [k, v] of Object.entries(spec.routeParams)) {
        if (v !== undefined && v !== null && String(v).trim() !== "") {
          cleanParams[k] = String(v).trim();
        }
      }
    }

    const highlightId = spec.highlightId ? String(spec.highlightId).trim() : "";
    const highlightTag = spec.highlightTag
      ? String(spec.highlightTag).trim()
      : "";
    const highlightType = spec.highlightType || "broadcast";
    const isHighlighted = Boolean(
      spec.isHighlighted ?? Boolean(highlightId || highlightTag),
    );

    if (highlightId && !cleanParams.highlightId) {
      cleanParams.highlightId = highlightId;
    }
    if (highlightType && !cleanParams.highlightType) {
      cleanParams.highlightType = highlightType;
    }
    if (highlightTag && !cleanParams.highlightTag) {
      cleanParams.highlightTag = highlightTag;
    }

    const notifDoc: Record<string, unknown> = {
      id: notifRef.id,
      userId: primaryRecipientId,
      recipientId: primaryRecipientId,
      authUid: recipient.authUid,
      learnerId: recipient.learnerDocId,
      type: spec.type,
      title: spec.title,
      message: spec.body,
      route: spec.route,
      routeParams: cleanParams,
      link: spec.webLink,
      webLink: spec.webLink,
      tagLabel: spec.tagLabel,
      tagTone: spec.tagTone,
      highlightId: highlightId || null,
      highlightType,
      highlightTag: highlightTag || null,
      isHighlighted,
      read: false,
      isRead: false,
      _dispatchedByServer: true,
      createdAt: FieldValue.serverTimestamp(),
      timestamp: FieldValue.serverTimestamp(),
      ...stripUndefinedFields(spec.extraFirestoreFields),
    };

    batch.set(notifRef, notifDoc);
    opCount++;
    written++;

    if (recipient.authUid) {
      batch.set(
        db
          .collection("users")
          .doc(recipient.authUid)
          .collection("notifications")
          .doc(notifRef.id),
        notifDoc,
      );
      opCount++;
    }

    if (opCount >= 420) {
      batchCommits.push(batch.commit());
      batch = db.batch();
      opCount = 0;
    }

    if (spec.sendPush === false) continue;
    if (!isPushAllowedByPrefs(recipient.preferences, spec.preferenceCategory)) {
      continue;
    }

    const fcmData = toFcmStringData({
      notifId: notifRef.id,
      type: spec.type,
      route: spec.route,
      webLink: spec.webLink,
      tagLabel: spec.tagLabel,
      tagTone: spec.tagTone,
      highlightId,
      highlightType,
      highlightTag,
      isHighlighted: isHighlighted ? "true" : "false",
      ...cleanParams,
    });

    const baseMessage = buildPlatformFcmBase({
      title: spec.title,
      body: spec.body,
      webLink: spec.webLink,
      dataPayload: fcmData,
      threadId: spec.threadId || spec.type,
      isHighlighted,
    });

    if (recipient.fcmToken) {
      directMessages.push({
        recipient,
        token: recipient.fcmToken,
        message: { token: recipient.fcmToken, ...baseMessage },
      });
    } else if (recipient.authUid) {
      const cond = `'${recipient.authUid}_prod' in topics || '${recipient.authUid}_beta' in topics`;
      fallbackTopicCalls.push(
        admin
          .messaging()
          .send({ condition: cond, ...baseMessage })
          .catch(() => null),
      );
    }

    if (recipient.authUid) {
      fallbackTopicCalls.push(
        admin
          .messaging()
          .send({
            topic: `web_${recipient.authUid}`,
            notification: baseMessage.notification,
            webpush: baseMessage.webpush,
            data: fcmData,
          })
          .catch(() => null),
      );
    }
  }

  if (opCount > 0) batchCommits.push(batch.commit());
  await Promise.all(batchCommits);

  let pushed = 0;
  for (let i = 0; i < directMessages.length; i += 450) {
    const slice = directMessages.slice(i, i + 450);
    const res = await admin
      .messaging()
      .sendEach(slice.map((item) => item.message));
    pushed += res.successCount;

    const pruneJobs: Promise<unknown>[] = [];
    res.responses.forEach((r, idx) => {
      if (!r.success && isDeadTokenError(r.error)) {
        pruneJobs.push(pruneStaleToken(slice[idx].recipient, slice[idx].token));
      }
    });
    if (pruneJobs.length > 0) await Promise.allSettled(pruneJobs);
  }

  if (fallbackTopicCalls.length > 0) {
    await Promise.allSettled(fallbackTopicCalls);
  }

  return { written, pushed };
}

export async function dispatchStaffNotification(
  input: StaffDispatchInput,
): Promise<void> {
  const staffUid = String(input.staffUid || "").trim();
  if (!staffUid) return;

  const db = admin.firestore();
  const userSnap = await db.collection("users").doc(staffUid).get();
  if (!userSnap.exists) return;

  const notifRef = db
    .collection("users")
    .doc(staffUid)
    .collection("notifications")
    .doc();
  const highlightId = input.highlightId
    ? String(input.highlightId).trim()
    : null;
  const isHighlighted = Boolean(highlightId);

  const payload = {
    id: notifRef.id,
    userId: staffUid,
    recipientId: staffUid,
    title: input.title,
    message: input.body,
    type: input.type,
    link: input.webLink,
    webLink: input.webLink,
    tagLabel: input.tagLabel,
    tagTone: input.tagTone,
    highlightId,
    highlightType: input.highlightType || "assigned",
    isHighlighted,
    isRead: false,
    read: false,
    _dispatchedByServer: true,
    createdAt: FieldValue.serverTimestamp(),
    ...stripUndefinedFields(input.extraFirestoreFields),
  };

  await notifRef.set(payload);

  const prefs = userSnap.data()?.notificationPreferences || {};
  if (prefs.masterPush === false) return;

  const fcmData = toFcmStringData({
    notifId: notifRef.id,
    type: input.type,
    route: "/notifications",
    webLink: input.webLink,
    tagLabel: input.tagLabel,
    tagTone: input.tagTone,
    highlightId: highlightId || "",
    isHighlighted: isHighlighted ? "true" : "false",
  });

  const baseMessage = buildPlatformFcmBase({
    title: input.title,
    body: input.body,
    webLink: input.webLink,
    dataPayload: fcmData,
    threadId: `${input.type}_${staffUid}`,
    isHighlighted,
  });

  await Promise.allSettled([
    admin.messaging().send({
      topic: `web_${staffUid}`,
      notification: baseMessage.notification,
      webpush: baseMessage.webpush,
      data: fcmData,
    }),
    ...(typeof userSnap.data()?.fcmToken === "string" &&
    userSnap.data()?.fcmToken
      ? [
          admin.messaging().send({
            token: userSnap.data()!.fcmToken,
            ...baseMessage,
          }),
        ]
      : []),
  ]);
}

export async function revokeTokenFromAllMlabTopics(
  oldToken: string,
  authUid?: string | null,
  campusId?: string | null,
): Promise<void> {
  const cleanToken = String(oldToken || "").trim();
  if (!cleanToken) return;

  const topics: string[] = [];
  for (const suffix of ["_dev", "_beta", "_prod"]) {
    topics.push(`all_learners${suffix}`);
    if (authUid) topics.push(`${authUid}${suffix}`);
    if (campusId) topics.push(`campus_${campusId}${suffix}`);
  }
  if (authUid) topics.push(`web_${authUid}`);

  await Promise.allSettled(
    topics.map((topic) =>
      admin.messaging().unsubscribeFromTopic([cleanToken], topic),
    ),
  );
}

// ============================================================================
// 1. ZERO-TRUST DEVICE OVERRIDE & DROP TOPIC REVOCATION
// ============================================================================

export const onLearnerDeviceTokenChanged = onDocumentUpdated(
  { document: "learners/{learnerId}", region: "us-central1" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const oldToken =
      typeof before.fcmToken === "string" ? before.fcmToken.trim() : "";
    const newToken =
      typeof after.fcmToken === "string" ? after.fcmToken.trim() : "";
    const wasDropped =
      before.status !== "dropped" && after.status === "dropped";

    const authUid =
      String(after.authUid || before.authUid || "").trim() || null;
    const campusId =
      String(after.campusId || before.campusId || "").trim() || null;

    if (oldToken && oldToken !== newToken) {
      await revokeTokenFromAllMlabTopics(oldToken, authUid, campusId);
    }

    if (wasDropped && newToken) {
      await revokeTokenFromAllMlabTopics(newToken, authUid, campusId);
      await event.data?.after.ref
        .update({ fcmToken: FieldValue.delete() })
        .catch(() => null);
    }
  },
);

// ============================================================================
// 2. WEB BROWSER PUSH TOPIC REGISTRATION
// ============================================================================

export const subscribeWebTokenToTopic = onCall(async (request) => {
  const auth = request.auth;
  if (!auth) {
    throw new HttpsError("unauthenticated", "Authentication required.");
  }

  const { token } = request.data as { token?: string };
  if (!token || typeof token !== "string" || !token.trim()) {
    throw new HttpsError(
      "invalid-argument",
      "Valid FCM registration token is required.",
    );
  }

  const cleanToken = token.trim();
  const webTopic = `web_${auth.uid}`;

  try {
    await admin.messaging().subscribeToTopic([cleanToken], webTopic);
    return { success: true, topic: webTopic };
  } catch (error: any) {
    logger.error(`[subscribeWebTokenToTopic] Failed for ${webTopic}:`, error);
    throw new HttpsError("internal", "Failed to subscribe web push token.");
  }
});

// ============================================================================
// 3. UNIFIED NOTIFICATION DISPATCHER (BROADCASTS + @MENTION TAG HIGHLIGHTS)
// ============================================================================

export const onNotificationCreated = onDocumentCreated(
  { document: "notifications/{notifId}", region: "us-central1" },
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const data = snap.data();
    if (!data || data._dispatchedByServer) return;

    const notifId = event.params.notifId;
    const db = admin.firestore();
    const rawRecipient = String(data.recipientId || data.userId || "").trim();
    const type = String(data.type || "system").trim();
    if (!rawRecipient) return;

    // ── BRANCH A: SYSTEM & CAMPUS MASS BROADCASTS ──
    const baseBroadcastTarget = rawRecipient.replace(/_(prod|beta|dev)$/, "");
    if (
      type === "system" &&
      (baseBroadcastTarget === "all_learners" ||
        baseBroadcastTarget.startsWith("campus_"))
    ) {
      const targetCondition = `'${baseBroadcastTarget}_prod' in topics || '${baseBroadcastTarget}_beta' in topics`;
      const displayTitle = String(data.title || "mLab Announcement").trim();
      const displayBody = stripHtmlToPlain(
        data.message || "Tap to view announcement.",
      );
      const tagLabel = baseBroadcastTarget.startsWith("campus_")
        ? "Campus Notice"
        : "Announcement";
      const webLink = `/portal?notifId=${notifId}&highlight=${notifId}`;

      await snap.ref
        .update({
          route: "/notifications",
          routeParams: {
            notifId,
            highlightId: notifId,
            highlightType: "broadcast",
          },
          webLink,
          link: webLink,
          tagLabel,
          tagTone: "info",
          highlightId: notifId,
          highlightType: "broadcast",
          isHighlighted: true,
          _dispatchedByServer: true,
        })
        .catch(() => null);

      const fcmData = toFcmStringData({
        notifId,
        type: "system",
        route: "/notifications",
        webLink,
        tagLabel,
        tagTone: "info",
        highlightId: notifId,
        highlightType: "broadcast",
        isHighlighted: "true",
      });

      const baseMsg = buildPlatformFcmBase({
        title: displayTitle,
        body: displayBody,
        webLink,
        dataPayload: fcmData,
        threadId: `broadcast_${baseBroadcastTarget}`,
        isHighlighted: true,
      });

      await admin
        .messaging()
        .send({ condition: targetCondition, ...baseMsg })
        .catch((err) =>
          logger.error(
            `[onNotificationCreated] Broadcast push failed for ${baseBroadcastTarget}:`,
            err,
          ),
        );
      return;
    }

    // ── BRANCH B: @MENTION TAG NOTIFICATIONS (MESSAGE SCROLL + HIGHLIGHT) ──
    if (type === "community_mention") {
      const cohortId = String(data.cohortId || "").trim();
      const channelId = String(data.channelId || "").trim();
      let messageId = String(data.messageId || data.highlightId || "").trim();
      let highlightTag = String(data.highlightTag || "").trim();

      if (!messageId && channelId) {
        const recentMsgs = await db
          .collection("community_messages")
          .where("channelId", "==", channelId)
          .orderBy("createdAt", "desc")
          .limit(5)
          .get()
          .catch(() => null);

        const matchedMsg = recentMsgs?.docs.find((d) => {
          const m = d.data();
          const mentionsArr = Array.isArray(m.mentions) ? m.mentions : [];
          return (
            mentionsArr.includes(rawRecipient) ||
            (data.senderId && m.senderId === data.senderId)
          );
        });

        if (matchedMsg) {
          messageId = matchedMsg.id;
          const rawText = String(matchedMsg.data().text || "");
          const tagMatch = rawText.match(/@[\w.-]+(?:\s+[\w.-]+)?/);
          if (!highlightTag && tagMatch) highlightTag = tagMatch[0];
        }
      }

      if (!highlightTag) highlightTag = "@Mention";

      const recipient = await resolveLearnerRecipient(rawRecipient);
      const webLink = `/community?cohortId=${encodeURIComponent(cohortId)}&channelId=${encodeURIComponent(channelId)}${
        messageId ? `&messageId=${encodeURIComponent(messageId)}` : ""
      }&highlight=mention`;

      const displayTitle = String(data.title || "You were mentioned").trim();
      const displayBody = stripHtmlToPlain(
        data.message || "Someone tagged you in the community hub.",
      );

      await snap.ref
        .update({
          messageId: messageId || null,
          route: "/community",
          routeParams: {
            cohortId,
            channelId,
            ...(messageId
              ? { messageId, highlightId: messageId }
              : { highlightId: notifId }),
            highlightType: "mention",
            highlightTag,
          },
          webLink,
          link: webLink,
          tagLabel: "@Mention",
          tagTone: "highlight",
          highlightId: messageId || notifId,
          highlightType: "mention",
          highlightTag,
          isHighlighted: true,
          _dispatchedByServer: true,
        })
        .catch(() => null);

      const prefs = recipient?.preferences || {};
      if (prefs.masterPush === false) return;

      const fcmData = toFcmStringData({
        notifId,
        type: "community_mention",
        route: "/community",
        cohortId,
        channelId,
        messageId,
        webLink,
        tagLabel: "@Mention",
        tagTone: "highlight",
        highlightId: messageId || notifId,
        highlightType: "mention",
        highlightTag,
        isHighlighted: "true",
      });

      const baseMsg = buildPlatformFcmBase({
        title: displayTitle,
        body: displayBody,
        webLink,
        dataPayload: fcmData,
        threadId: `community_${channelId || cohortId}`,
        isHighlighted: true,
      });

      if (recipient?.fcmToken) {
        await admin
          .messaging()
          .send({ token: recipient.fcmToken, ...baseMsg })
          .catch((err) => {
            if (isDeadTokenError(err)) {
              return pruneStaleToken(recipient, recipient.fcmToken!);
            }
            return null;
          });
      } else {
        const targetUid = recipient?.authUid || rawRecipient;
        const cond = `'${targetUid}_prod' in topics || '${targetUid}_beta' in topics`;
        await admin
          .messaging()
          .send({ condition: cond, ...baseMsg })
          .catch(() => null);
      }

      const webUid = recipient?.authUid || rawRecipient;
      await admin
        .messaging()
        .send({
          topic: `web_${webUid}`,
          notification: baseMsg.notification,
          webpush: baseMsg.webpush,
          data: fcmData,
        })
        .catch(() => null);
    }
  },
);

// ============================================================================
// 4. COMMUNITY HUB: REAL-TIME DM, CHANNEL & @CHANNEL TAG NOTIFICATIONS
// ============================================================================

export const onCommunityMessageCreated = onDocumentCreated(
  { document: "community_messages/{messageId}", region: "us-central1" },
  async (event) => {
    const msg = event.data?.data();
    if (!msg) return;

    const messageId = event.params.messageId;
    const {
      cohortId,
      channelId,
      text = "",
      senderId,
      senderName = "Team Member",
      mentions = [],
    } = msg;

    if (!cohortId || !channelId || !senderId) return;

    const db = admin.firestore();
    const isDirect = String(channelId).startsWith("dm_");
    const mentionSet = new Set<string>(Array.isArray(mentions) ? mentions : []);
    const isChannelWideTag =
      !isDirect && /\B@(everyone|channel|here)\b/i.test(String(text));

    let recipientUids: string[] = [];
    let channelDisplayName = "general";

    if (isDirect) {
      const parts = String(channelId).replace(/^dm_/, "").split("_");
      recipientUids = parts.filter((uid) => uid && uid !== senderId);
    } else {
      const channelSnap = await db
        .collection("community_channels")
        .doc(channelId)
        .get();
      const channelData = channelSnap.exists ? channelSnap.data() || {} : {};
      channelDisplayName = String(channelData.name || "general").replace(
        /^#/,
        "",
      );

      if (channelData.isPrivate && Array.isArray(channelData.members)) {
        recipientUids = channelData.members.filter(
          (uid: string) => uid && uid !== senderId,
        );
      } else {
        const rosterSnap = await db
          .collection("cohort_roster")
          .doc(cohortId)
          .collection("members")
          .get();
        recipientUids = rosterSnap.docs
          .map((d) => d.id)
          .filter((uid) => uid && uid !== senderId);
      }
    }

    const handleMentionsHere = Boolean(msg.serverMentions);
    const targets = Array.from(new Set(recipientUids)).filter(
      (uid) => handleMentionsHere || !mentionSet.has(uid),
    );
    if (targets.length === 0) return;

    const cleanSnippet =
      String(text || "Sent an attachment")
        .replace(/\d{9,}/g, "•••")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120) || "Sent a file attachment";

    await dispatchBulkLearnerNotifications(targets, (recipient) => {
      const uid = recipient.authUid || "";
      const isDirectMention = mentionSet.has(uid) || isChannelWideTag;

      const notifType = isDirectMention
        ? "community_mention"
        : isDirect
          ? "community_dm"
          : "community_message";

      const highlightType = isDirectMention
        ? "mention"
        : isDirect
          ? "dm"
          : "message";

      const highlightTag = isChannelWideTag
        ? "@channel"
        : isDirectMention
          ? `@${recipient.fullName.split(" ")[0]}`
          : null;

      const tagLabel = isDirectMention
        ? isChannelWideTag
          ? "@Channel"
          : "@Mention"
        : isDirect
          ? "Direct Message"
          : `#${channelDisplayName}`;

      const tagTone = isDirectMention
        ? "highlight"
        : isDirect
          ? "info"
          : "neutral";

      const title = isDirectMention
        ? `${senderName} mentioned you in #${channelDisplayName}`
        : isDirect
          ? `New message from ${senderName}`
          : `#${channelDisplayName} · ${senderName}`;

      const webLink = `/community?cohortId=${encodeURIComponent(cohortId)}&channelId=${encodeURIComponent(channelId)}&messageId=${encodeURIComponent(messageId)}${
        isDirectMention ? "&highlight=mention" : ""
      }`;

      return {
        type: notifType,
        title,
        body: cleanSnippet,
        route: "/community",
        routeParams: {
          cohortId,
          channelId,
          messageId,
          senderId,
          highlightId: messageId,
          highlightType,
          ...(highlightTag ? { highlightTag } : {}),
        },
        webLink,
        tagLabel,
        tagTone,
        highlightId: messageId,
        highlightType,
        highlightTag,
        isHighlighted: isDirect || isDirectMention,
        threadId: `community_${channelId}`,
        preferenceCategory: isDirectMention
          ? "always"
          : isDirect
            ? "communityMessages"
            : "communityChannels",
        extraFirestoreFields: {
          cohortId,
          channelId,
          messageId,
          senderId,
          senderName,
        },
      };
    });
  },
);

// ============================================================================
// 5. WORKPLACE LOGBOOK STATUS (MOBILE /workplace-logbook + REMEDIAL EMAIL)
// ============================================================================

export const onWorkplaceLogStatusChanged = onDocumentUpdated(
  { document: "workplace_logs/{logId}", secrets: [mailgunSecret] },
  async (event) => {
    const beforeData = event.data?.before.data();
    const afterData = event.data?.after.data();
    const logId = event.params.logId;
    if (!beforeData || !afterData) return;

    const prevStatus = String(beforeData.status || "")
      .trim()
      .toLowerCase();
    const nextStatus = String(afterData.status || "")
      .trim()
      .toLowerCase();

    if (prevStatus === nextStatus) return;
    if (nextStatus !== "approved" && nextStatus !== "rejected") return;

    const isApproved = nextStatus === "approved";
    const db = admin.firestore();

    try {
      const rawLearnerId = String(
        afterData.authUid || afterData.learnerId || "",
      ).trim();
      if (!rawLearnerId) return;

      const reviewerUid = String(
        afterData.verifiedBy ||
          afterData.verifiedMentorId ||
          afterData.mentorId ||
          "",
      ).trim();

      let mentorDisplayName = String(afterData.mentorName || "").trim();
      if (!mentorDisplayName && reviewerUid) {
        const mentorSnap = await db.collection("users").doc(reviewerUid).get();
        if (mentorSnap.exists) {
          mentorDisplayName =
            mentorSnap.data()?.fullName || mentorSnap.data()?.name || "";
        }
      }
      if (!mentorDisplayName) mentorDisplayName = "Your Workplace Mentor";

      const formattedDate = afterData.dateString
        ? new Date(afterData.dateString).toLocaleDateString("en-ZA", {
            timeZone: "Africa/Johannesburg",
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          })
        : "your recent shift";

      const hoursLogged = Number(afterData.totalHours || 0);
      const shiftSummary =
        afterData.startTime && afterData.endTime
          ? `${afterData.startTime} – ${afterData.endTime} (${hoursLogged}h)`
          : `${hoursLogged} hour(s)`;

      const moduleName =
        afterData.moduleName ||
        afterData.workActivityLabel ||
        "Workplace Experience Logbook";

      const rawNoteHtml = isApproved
        ? afterData.supervisorComment
        : afterData.rejectionReason;
      const plainNote = stripHtmlToPlain(rawNoteHtml);
      const safeRichNoteHtml = sanitizeEmailRichHtml(rawNoteHtml);

      const notifTitle = isApproved
        ? "Workplace Logbook Approved"
        : "Logbook Entry Returned — Action Required";

      const notifBody = isApproved
        ? `${mentorDisplayName} approved and signed your logbook for ${formattedDate}.${
            plainNote ? ` Note: "${plainNote.slice(0, 120)}"` : ""
          }`
        : `${mentorDisplayName} returned your logbook for ${formattedDate} for revision.${
            plainNote ? ` Feedback: "${plainNote.slice(0, 120)}"` : ""
          }`;

      const webLink = `/portal?tab=attendance&logId=${encodeURIComponent(logId)}&highlight=${encodeURIComponent(logId)}`;

      await dispatchLearnerNotification({
        learnerIdOrUid: rawLearnerId,
        type: isApproved ? "workplace_log_approved" : "workplace_log_rejected",
        title: notifTitle,
        body: notifBody,
        route: "/workplace-logbook",
        routeParams: {
          logId,
          cohortId: afterData.cohortId || undefined,
          statusFilter: isApproved ? "Approved" : "Rejected",
        },
        webLink,
        tagLabel: isApproved ? "Logbook Approved" : "Action Required · Logbook",
        tagTone: isApproved ? "success" : "danger",
        highlightId: logId,
        highlightType: isApproved ? "approved" : "rejected",
        highlightTag: afterData.dateString || "Timesheet",
        isHighlighted: true,
        threadId: `workplace_${rawLearnerId}`,
        preferenceCategory: "workplaceLogs",
        extraFirestoreFields: {
          logId,
          cohortId: afterData.cohortId || null,
          dateString: afterData.dateString || null,
        },
      });

      if (!isApproved) {
        const recipient = await resolveLearnerRecipient(rawLearnerId);
        const cleanEmail = recipient?.email || "";

        if (isValidEmail(cleanEmail)) {
          const emailParams: EmailTemplateParams = {
            title: "Logbook Revision Required",
            subtitle: `Action Required · ${formattedDate}`,
            recipientName:
              afterData.learnerName || recipient?.fullName || "Learner",
            bodyHtml: `
              <p><strong>${mentorDisplayName}</strong> reviewed your workplace logbook entry for <strong>${formattedDate}</strong> and returned it for remedial updates before sign-off.</p>
              <div style="background-color: #fef2f2; padding: 15px; border-radius: 6px; border: 1px solid #fecaca; border-left: 4px solid #dc2626; margin: 20px 0;">
                  <p style="margin: 0 0 6px 0; color: #991b1b; font-size: 13px;"><strong>Log Date & Shift:</strong> ${formattedDate} (${shiftSummary})</p>
                  <p style="margin: 0 0 8px 0; color: #991b1b; font-size: 13px;"><strong>Module / Activity:</strong> ${moduleName}</p>
                  <p style="margin: 0 0 6px 0; color: #991b1b; font-size: 12px; font-weight: bold; text-transform: uppercase;">Supervisor Feedback:</p>
                  <div style="margin: 0; color: #7f1d1d; font-size: 13px; line-height: 1.55;">
                    ${safeRichNoteHtml || "<i>Please contact your workplace mentor for specific revision details.</i>"}
                  </div>
              </div>
              <div style="background-color: #fffbeb; padding: 15px; border-radius: 6px; border: 1px solid #fde68a; border-left: 4px solid #f59e0b; margin: 20px 0;">
                  <p style="margin: 0 0 8px 0; color: #92400e; font-size: 13px;"><strong>Remedial Actions Required:</strong></p>
                  <ol style="margin: 0; padding-left: 20px; color: #78350f; font-size: 13px; line-height: 1.65;">
                      <li style="margin-bottom: 6px;">Open your <strong>Workplace Logbook</strong> and locate the highlighted entry for <strong>${formattedDate}</strong>.</li>
                      <li style="margin-bottom: 6px;">Update your tasks performed, shift hours, or milestone tags per your supervisor's feedback.</li>
                      <li>Attach any requested supporting artifacts and resubmit for sign-off.</li>
                  </ol>
              </div>
            `,
            ctaText: "Revise & Resubmit Logbook",
            ctaLink: `${APP_URL}${webLink}`,
            showStepIndicator: false,
          };

          await sendMailgunEmail({
            to: cleanEmail,
            subject: `Action Required: Workplace Logbook Returned (${formattedDate})`,
            text: buildMlabEmailPlainText(emailParams),
            html: buildMlabEmailHtml(emailParams),
          });
        }
      }
    } catch (error) {
      logger.error(
        `[onWorkplaceLogStatusChanged] Error for log ${logId}:`,
        error,
      );
    }
  },
);

// ============================================================================
// 6. ASSESSMENT CALENDAR INVITE ENGINE (.ICS + MOBILE /learning-hub PUSH)
// ============================================================================

export const sendAssessmentCalendarInvites = onCall(
  { secrets: [mailgunSecret] },
  async (request: CallableRequest<InvitePayload>) => {
    const auth = request.auth;
    if (!auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const {
      assessmentId,
      title,
      scheduledDate,
      timeLimit,
      cohortIds,
      platformLink,
      moduleType,
      assessmentType,
      moduleNumber,
      qualificationTitle,
    } = request.data;

    if (!cohortIds || !Array.isArray(cohortIds) || cohortIds.length === 0) {
      throw new HttpsError("invalid-argument", "Missing required parameters.");
    }

    try {
      const db = admin.firestore();
      const learnersMap = new Map<
        string,
        { learnerId: string; email?: string; fullName: string }
      >();

      for (const cohortId of cohortIds) {
        const enrollmentsSnap = await db
          .collection("enrollments")
          .where("cohortId", "==", cohortId)
          .get();

        for (const doc of enrollmentsSnap.docs) {
          const eData = doc.data();
          const st = String(eData.status || "").toLowerCase();
          if (st.includes("drop") || st.includes("withdrawn")) continue;

          const learnerId = String(eData.learnerId || "").trim();
          if (!learnerId || learnersMap.has(learnerId)) continue;

          const learnerSnap = await db
            .collection("learners")
            .doc(learnerId)
            .get();
          if (learnerSnap.exists) {
            const data = learnerSnap.data()!;
            const resolvedEmail =
              data.email ||
              data.demographics?.learnerEmailAddress ||
              eData.email;
            learnersMap.set(learnerId, {
              learnerId,
              email: resolvedEmail
                ? String(resolvedEmail).trim().toLowerCase()
                : undefined,
              fullName: data.fullName || "Learner",
            });
          }
        }
      }

      if (learnersMap.size === 0) {
        return { success: true, message: "No active learners found." };
      }

      const formatLabel = (str?: string) =>
        str ? str.charAt(0).toUpperCase() + str.slice(1).toLowerCase() : "";
      let assessmentDescriptor = "Practice Set / Activity";

      if (assessmentType && moduleType) {
        assessmentDescriptor = `${formatLabel(assessmentType)} ${formatLabel(moduleType)} Assessment`;
      } else if (assessmentType) {
        assessmentDescriptor = `${formatLabel(assessmentType)} Assessment`;
      } else if (moduleType) {
        assessmentDescriptor =
          moduleType.toLowerCase() === "workplace"
            ? "Workplace Logbook"
            : `${formatLabel(moduleType)} Module`;
      }

      const isScheduled = Boolean(scheduledDate);
      let googleCalendarLink = "";
      let icsAttachment: any = null;
      let sastFormattedDate = "";

      if (isScheduled) {
        const startDate = new Date(scheduledDate);
        const endDate = new Date(
          startDate.getTime() + (timeLimit || 60) * 60000,
        );

        sastFormattedDate = new Intl.DateTimeFormat("en-ZA", {
          timeZone: "Africa/Johannesburg",
          dateStyle: "full",
          timeStyle: "short",
        }).format(startDate);

        const formatICSDate = (date: Date) =>
          date.toISOString().replace(/-|:|\.\d\d\d/g, "");
        const dtStart = formatICSDate(startDate);
        const dtEnd = formatICSDate(endDate);
        const dtStamp = formatICSDate(new Date());

        googleCalendarLink = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
          `mLab: ${title}`,
        )}&dates=${dtStart}/${dtEnd}&details=${encodeURIComponent(
          `Your secure assessment module is scheduled.\n\nAccess Link: ${platformLink}`,
        )}`;

        const icsString = [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//mLab//AssessmentPortal//EN",
          "CALSCALE:GREGORIAN",
          "METHOD:REQUEST",
          "BEGIN:VEVENT",
          `UID:assmnt-${assessmentId}-${Date.now()}@mlab.co.za`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART:${dtStart}`,
          `DTEND:${dtEnd}`,
          `SUMMARY:mLab ${assessmentDescriptor}: ${title}`,
          `DESCRIPTION:Your assessment module is scheduled.\\n\\nAccess Link: ${platformLink}`,
          `URL:${platformLink}`,
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "DESCRIPTION:mLab Assessment in 1 Day",
          "TRIGGER:-PT1440M",
          "END:VALARM",
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "DESCRIPTION:mLab Assessment in 1 Hour",
          "TRIGGER:-PT60M",
          "END:VALARM",
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "DESCRIPTION:mLab Assessment starting soon!",
          "TRIGGER:-PT10M",
          "END:VALARM",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n");

        icsAttachment = {
          filename: `mLab_Assessment_${assessmentId}.ics`,
          data: Buffer.from(icsString, "utf-8"),
          contentType: "text/calendar",
        };
      }

      const webLink = `/portal/assessments?assessmentId=${encodeURIComponent(assessmentId)}&highlight=${encodeURIComponent(assessmentId)}`;

      await dispatchBulkLearnerNotifications(
        Array.from(learnersMap.keys()),
        () => ({
          type: isScheduled ? "assessment_scheduled" : "assessment_assigned",
          title: isScheduled
            ? `${assessmentDescriptor} Scheduled`
            : `New ${assessmentDescriptor}`,
          body: isScheduled
            ? `"${title}" is scheduled for ${sastFormattedDate} (SAST).`
            : `"${title}" has been assigned to your cohort.`,
          route: "/learning-hub",
          routeParams: {
            assessmentId,
            cohortId: cohortIds[0],
            ...(moduleNumber ? { moduleNumber } : {}),
          },
          webLink,
          tagLabel: isScheduled
            ? "Scheduled Exam"
            : moduleNumber || "New Assessment",
          tagTone: isScheduled ? "highlight" : "info",
          highlightId: assessmentId,
          highlightType: isScheduled ? "scheduled" : "assigned",
          highlightTag:
            moduleNumber || (isScheduled ? "Scheduled" : "Assigned"),
          isHighlighted: true,
          preferenceCategory: "academicAlerts",
        }),
      );

      const moduleMetaHtml =
        moduleNumber || qualificationTitle
          ? `<div style="margin-top: 10px; color: #475569; font-size: 13px;">
              ${moduleNumber ? `<strong>Module Code:</strong> ${moduleNumber}<br/>` : ""}
              ${qualificationTitle ? `<strong>Programme:</strong> ${qualificationTitle}` : ""}
            </div>`
          : "";

      const emailPromises = Array.from(learnersMap.values())
        .filter((l) => isValidEmail(l.email))
        .map((learner) => {
          const emailParams: EmailTemplateParams = {
            title: isScheduled
              ? `${assessmentDescriptor} Scheduled`
              : `New ${assessmentDescriptor} Assigned`,
            subtitle: title,
            recipientName: learner.fullName,
            bodyHtml: isScheduled
              ? `<p>You have been scheduled for a new <strong>${assessmentDescriptor}</strong>: <em>${title}</em>.</p>
                 ${moduleMetaHtml}
                 <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; border: 1px solid #dde4e8; border-left: 4px solid #0ea5e9; margin: 20px 0;">
                     <p style="margin: 0; color: #073f4e; font-size: 13px;"><strong>Scheduled Start:</strong> ${sastFormattedDate}</p>
                 </div>
                 <p><strong>Add to your calendar:</strong> Open the attached <strong>.ics calendar file</strong> or use <a href="${googleCalendarLink}" target="_blank" style="color: #0ea5e9; text-decoration: underline;">Google Calendar</a>.</p>`
              : `<p>A new <strong>${assessmentDescriptor}</strong> has been assigned to your class: <em>${title}</em>.</p>
                 ${moduleMetaHtml}
                 <p>Log in to review the requirements and begin.</p>`,
            ctaText: isScheduled
              ? "Go to Assessment Portal"
              : `Start ${assessmentDescriptor} Now`,
            ctaLink: platformLink,
            showStepIndicator: false,
          };

          const mailgunPayload: any = {
            to: learner.email!,
            subject: isScheduled
              ? `Action Required: Scheduled ${assessmentDescriptor} - ${title}`
              : `New ${assessmentDescriptor} Assigned: ${title}`,
            text: buildMlabEmailPlainText(emailParams),
            html: buildMlabEmailHtml(emailParams),
            ...(icsAttachment ? { attachment: [icsAttachment] } : {}),
          };

          return sendMailgunEmail(mailgunPayload);
        });

      await Promise.allSettled(emailPromises);

      return {
        success: true,
        message: `Notifications sent to ${learnersMap.size} learners.`,
      };
    } catch (error: any) {
      logger.error("[sendAssessmentCalendarInvites] Critical error:", error);
      throw new HttpsError("internal", "Failed to process and send invites.");
    }
  },
);

// ============================================================================
// 7. ASSESSMENT COLLABORATOR ADDED TRIGGER
// ============================================================================

export const onAssessmentCollaboratorAdded = onDocumentUpdated(
  { document: "assessments/{assessmentId}", secrets: [mailgunSecret] },
  async (event) => {
    if (!event.data) return;

    const beforeData = event.data.before.data();
    const afterData = event.data.after.data();
    if (!beforeData || !afterData) return;

    const beforeCollabs: string[] = beforeData.collaboratorIds || [];
    const afterCollabs: string[] = afterData.collaboratorIds || [];
    const newCollabs = afterCollabs.filter((id) => !beforeCollabs.includes(id));

    if (newCollabs.length === 0) return;

    const db = admin.firestore();
    const assessmentId = event.params.assessmentId;
    const workbookTitle = afterData.title || "Untitled Workbook";
    const relativeLink = `/facilitator/assessments/builder/${assessmentId}?highlight=${assessmentId}`;
    const workbookLink = `${APP_URL}${relativeLink}`;

    let inviterName = "A colleague";
    if (afterData.lastUpdatedBy) {
      const inviterDoc = await db
        .collection("users")
        .doc(afterData.lastUpdatedBy)
        .get();
      if (inviterDoc.exists) {
        inviterName = inviterDoc.data()?.fullName || inviterName;
      }
    }

    const tasks: Promise<unknown>[] = [];

    for (const userId of newCollabs) {
      const invitedDoc = await db.collection("users").doc(userId).get();
      if (!invitedDoc.exists) continue;

      const invitedData = invitedDoc.data();
      const invitedEmail = invitedData?.email;
      const invitedName = invitedData?.fullName || "Staff Member";

      tasks.push(
        dispatchStaffNotification({
          staffUid: userId,
          type: "collaboration",
          title: "New Collaboration Invite",
          body: `${inviterName} added you as a collaborator on "${workbookTitle}".`,
          webLink: relativeLink,
          tagLabel: "Collaborator",
          tagTone: "highlight",
          highlightId: assessmentId,
        }),
      );

      if (isValidEmail(invitedEmail)) {
        const emailParams: EmailTemplateParams = {
          title: "Collaboration Invite",
          subtitle: workbookTitle,
          recipientName: invitedName,
          bodyHtml: `
            <p><strong>${inviterName}</strong> invited you to collaborate on a curriculum workbook in the mLab Assessment Center.</p>
            <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; border: 1px solid #dde4e8; border-left: 4px solid #94c73d; margin: 20px 0;">
                <p style="margin: 0; color: #073f4e; font-size: 13px;"><strong>Role:</strong> Authorized Collaborator</p>
            </div>
          `,
          ctaText: "Open Workbook",
          ctaLink: workbookLink,
          showStepIndicator: false,
        };

        tasks.push(
          sendMailgunEmail({
            to: invitedEmail,
            subject: `Collaboration Invite: ${workbookTitle}`,
            text: buildMlabEmailPlainText(emailParams),
            html: buildMlabEmailHtml(emailParams),
          }),
        );
      }
    }

    await Promise.allSettled(tasks);
  },
);

// ============================================================================
// 8. SUBMISSION STATUS CHANGE (SUBMITTED, MISSED, GRADED C/NYC, REWORK)
// ============================================================================

export const onSubmissionStatusChange = onDocumentUpdated(
  { document: "learner_submissions/{submissionId}", secrets: [mailgunSecret] },
  async (event) => {
    const beforeData = event.data?.before.data();
    const afterData = event.data?.after.data();
    const submissionId = event.params.submissionId;
    if (!beforeData || !afterData) return;

    const db = admin.firestore();
    const learnerId = String(afterData.learnerId || "").trim();
    const learnerTarget = String(afterData.authUid || learnerId).trim();
    const cohortId = String(afterData.cohortId || "").trim();
    const assessmentId = String(afterData.assessmentId || "").trim();
    const moduleCode = String(afterData.moduleNumber || "").trim();
    const moduleName = String(
      afterData.title || moduleCode || "Assessment",
    ).trim();

    const getUser = async (uid?: string) =>
      uid ? (await db.collection("users").doc(uid).get()).data() || null : null;
    const getLearner = async (uid?: string) =>
      uid
        ? (await db.collection("learners").doc(uid).get()).data() || null
        : null;
    const cohortStaff = cohortId
      ? (await db.collection("cohorts").doc(cohortId).get()).data() || {}
      : {};

    try {
      // 1. SUBMITTED (including Auto-Submitted by Exam Sweeper)
      if (
        beforeData.status !== "submitted" &&
        afterData.status === "submitted"
      ) {
        const assessorUid = afterData.gradedBy || cohortStaff.assessorId;
        const facilitatorUid = cohortStaff.facilitatorId;
        const [assessor, facilitator, learner] = await Promise.all([
          getUser(assessorUid),
          getUser(facilitatorUid),
          getLearner(learnerId),
        ]);

        const learnerName = learner?.fullName || "A learner";

        if (afterData.autoSubmitted && learnerTarget) {
          await dispatchLearnerNotification({
            learnerIdOrUid: learnerTarget,
            type: "assessment_auto_submitted",
            title: "Assessment Auto-Submitted",
            body: `Time expired on "${moduleName}". Your saved work was automatically submitted for grading.`,
            route: "/learning-hub",
            routeParams: { submissionId, assessmentId, cohortId },
            webLink: `/portal/assessments/${submissionId}?highlight=${submissionId}`,
            tagLabel: "Auto-Submitted",
            tagTone: "info",
            highlightId: submissionId,
            highlightType: "assigned",
            highlightTag: moduleCode || "PoE",
            isHighlighted: true,
          });
        }

        if (assessorUid) {
          await dispatchStaffNotification({
            staffUid: assessorUid,
            type: "poe_submitted",
            title: "New PoE Ready for Grading",
            body: `${learnerName} submitted "${moduleName}".`,
            webLink: `/assessments/grade/${submissionId}?highlight=${submissionId}`,
            tagLabel: moduleCode || "Grading Queue",
            tagTone: "highlight",
            highlightId: submissionId,
          });
        }

        if (isValidEmail(assessor?.email)) {
          const params: EmailTemplateParams = {
            title: "New PoE Submitted",
            subtitle: moduleName,
            recipientName: assessor!.fullName || "Assessor",
            bodyHtml: `<p><strong>${learnerName}</strong> submitted their Portfolio of Evidence for <strong>${moduleName}</strong>.</p>
                       <p>The submission is waiting in your grading queue.</p>`,
            ctaText: "Review & Grade",
            ctaLink: `${APP_URL}/assessments/grade/${submissionId}`,
            showStepIndicator: false,
          };
          await sendMailgunEmail({
            to: assessor!.email,
            subject: `Action Required: New PoE Submitted — ${moduleName}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }

        if (isValidEmail(facilitator?.email)) {
          const params: EmailTemplateParams = {
            title: "Learner Progress Update",
            subtitle: moduleName,
            recipientName: facilitator!.fullName || "Facilitator",
            bodyHtml: `<p><strong>${learnerName}</strong> submitted their work for <strong>${moduleName}</strong> and it has been routed for grading.</p>`,
            ctaText: "View Class Progress",
            ctaLink: `${APP_URL}/cohorts/${cohortId}`,
            showStepIndicator: false,
          };
          await sendMailgunEmail({
            to: facilitator!.email,
            subject: `Progress Update: ${learnerName}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }
      }

      // 2. MISSED ASSESSMENT WINDOW (Exam Sweeper)
      if (
        beforeData.status !== "missed" &&
        afterData.status === "missed" &&
        learnerTarget
      ) {
        await dispatchLearnerNotification({
          learnerIdOrUid: learnerTarget,
          type: "assessment_missed",
          title: "Assessment Window Missed",
          body: `The scheduled window for "${moduleName}" closed without a submission. Contact your facilitator if you require an override.`,
          route: "/learning-hub",
          routeParams: { submissionId, assessmentId, cohortId },
          webLink: `/portal/assessments/${submissionId}?highlight=${submissionId}`,
          tagLabel: "Missed Window",
          tagTone: "danger",
          highlightId: submissionId,
          highlightType: "nyc",
          highlightTag: moduleCode || "Overdue",
          isHighlighted: true,
        });
      }

      // 3. GRADED (Competent vs Not Yet Competent)
      if (beforeData.status !== "graded" && afterData.status === "graded") {
        const moderatorUid =
          afterData.moderation?.moderatedBy || cohortStaff.moderatorId;
        const [moderator, learner] = await Promise.all([
          getUser(moderatorUid),
          getLearner(learnerId),
        ]);

        const marks = afterData.marks ?? 0;
        const totalMarks = afterData.totalMarks ?? 100;
        const compRaw = String(afterData.competency || "").toUpperCase();
        const isCompetent = ["C", "HC", "3", "4", "COMPETENT"].includes(
          compRaw,
        );
        const competencyLabel = isCompetent ? "Competent" : "Not Yet Competent";

        if (learnerTarget) {
          await dispatchLearnerNotification({
            learnerIdOrUid: learnerTarget,
            type: "assessment_graded",
            title: `Assessment Graded: ${competencyLabel}`,
            body: `"${moduleName}" was graded (${marks}/${totalMarks} · ${competencyLabel}). Tap to review assessor feedback.`,
            route: "/learning-hub",
            routeParams: {
              submissionId,
              assessmentId,
              cohortId,
              outcome: isCompetent ? "C" : "NYC",
            },
            webLink: `/portal/assessments/${submissionId}?highlight=${submissionId}`,
            tagLabel: isCompetent ? "Competent" : "NYC · Feedback",
            tagTone: isCompetent ? "success" : "danger",
            highlightId: submissionId,
            highlightType: isCompetent ? "competent" : "nyc",
            highlightTag: moduleCode || competencyLabel,
            isHighlighted: true,
            preferenceCategory: "academicAlerts",
          });
        }

        if (moderatorUid) {
          await dispatchStaffNotification({
            staffUid: moderatorUid,
            type: "moderation_ready",
            title: "Grading Ready for Moderation",
            body: `${learner?.fullName || "Learner"}'s grading on "${moduleName}" is ready for QA moderation.`,
            webLink: `/assessments/moderate/${submissionId}?highlight=${submissionId}`,
            tagLabel: "QA Moderation",
            tagTone: "info",
            highlightId: submissionId,
          });
        }

        if (isValidEmail(moderator?.email)) {
          const params: EmailTemplateParams = {
            title: "Grading Finalized for Moderation",
            subtitle: moduleName,
            recipientName: moderator!.fullName || "Moderator",
            bodyHtml: `<p>An Assessor finalized grading for <strong>${learner?.fullName || "Learner"}</strong> on <strong>${moduleName}</strong>.</p>`,
            ctaText: "Moderate Grade",
            ctaLink: `${APP_URL}/assessments/moderate/${submissionId}`,
            showStepIndicator: false,
          };
          await sendMailgunEmail({
            to: moderator!.email,
            subject: `Grading Finalized: ${moduleName}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }

        if (isValidEmail(learner?.email)) {
          const params: EmailTemplateParams = {
            title: "Assessment Graded",
            subtitle: moduleName,
            recipientName: learner!.fullName || "Learner",
            bodyHtml: `<p>Your assessment for <strong>${moduleName}</strong> has been graded.</p>
                       <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; border: 1px solid #dde4e8; border-left: 4px solid #0ea5e9; margin: 20px 0;">
                          <p style="margin: 0; color: #475569;"><strong>Score:</strong> ${marks} / ${totalMarks}<br/><strong>Outcome:</strong> ${competencyLabel}</p>
                       </div>`,
            ctaText: "View Feedback",
            ctaLink: `${APP_URL}/portal/assessments/${submissionId}`,
            showStepIndicator: false,
          };
          await sendMailgunEmail({
            to: learner!.email,
            subject: `Assessment Graded: ${moduleName}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }
      }

      // 4. MODERATION REWORK REQUESTED
      const wasRejected =
        (afterData.status === "rework" && beforeData.status !== "rework") ||
        (afterData.moderation?.status === "rejected" &&
          beforeData.moderation?.status !== "rejected");

      if (wasRejected) {
        const assessorUid = afterData.gradedBy || cohortStaff.assessorId;
        const assessor = await getUser(assessorUid);
        const moderatorName =
          afterData.moderation?.moderatorName || "The Internal Moderator";
        const modNotes = stripHtmlToPlain(afterData.moderation?.feedback);

        if (assessorUid) {
          await dispatchStaffNotification({
            staffUid: assessorUid,
            type: "moderation_rework",
            title: "Action Required: Moderation Rework",
            body: `${moderatorName} requested grading rework on "${moduleName}".`,
            webLink: `/assessments/grade/${submissionId}?highlight=${submissionId}`,
            tagLabel: "Moderation Rework",
            tagTone: "warning",
            highlightId: submissionId,
          });
        }

        if (isValidEmail(assessor?.email)) {
          const params: EmailTemplateParams = {
            title: "Action Required: Moderation Rework",
            subtitle: moduleName,
            recipientName: assessor!.fullName || "Assessor",
            bodyHtml: `<p>${moderatorName} requested a rework on your grading for <strong>${moduleName}</strong>.</p>
                       <div style="background-color: #fffbeb; padding: 15px; border-radius: 6px; border: 1px solid #fde68a; border-left: 4px solid #f59e0b; margin: 20px 0;">
                          <p style="margin: 0; color: #92400e;"><strong>Moderator Notes:</strong><br/><i>"${modNotes || "Please review the assessment grading."}"</i></p>
                       </div>`,
            ctaText: "Correct Assessment",
            ctaLink: `${APP_URL}/assessments/grade/${submissionId}`,
            showStepIndicator: false,
          };
          await sendMailgunEmail({
            to: assessor!.email,
            subject: `Action Required: Moderation Rework — ${moduleName}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }
      }
    } catch (error) {
      logger.error(
        `[onSubmissionStatusChange] Error on ${submissionId}:`,
        error,
      );
    }
  },
);

// ============================================================================
// 9. NEW ASSESSMENT CREATED (EMAIL + MOBILE /learning-hub HIGHLIGHT)
// ============================================================================

export const onAssessmentCreated = onDocumentCreated(
  { document: "assessments/{assessmentId}", secrets: [mailgunSecret] },
  async (event) => {
    const data = event.data?.data();
    if (!data || !data.cohortId) return;

    const assessmentId = event.params.assessmentId;
    const {
      title = "New Assessment",
      cohortId,
      availableFrom,
      dueDate,
      moduleNumber,
    } = data;
    const db = admin.firestore();

    try {
      const [cohortSnap, enrollSnap] = await Promise.all([
        db.collection("cohorts").doc(cohortId).get(),
        db.collection("enrollments").where("cohortId", "==", cohortId).get(),
      ]);

      const cohortData = cohortSnap.data() || {};
      const learnerIdsSet = new Set<string>(
        Array.isArray(cohortData.learnerIds) ? cohortData.learnerIds : [],
      );

      enrollSnap.docs.forEach((d) => {
        const e = d.data();
        const st = String(e.status || "").toLowerCase();
        if (!st.includes("drop") && !st.includes("withdrawn") && e.learnerId) {
          learnerIdsSet.add(String(e.learnerId).trim());
        }
      });

      const targetLearnerIds = Array.from(learnerIdsSet);
      if (targetLearnerIds.length === 0) return;

      const webLink = `/portal/assessments?assessmentId=${encodeURIComponent(assessmentId)}&highlight=${encodeURIComponent(assessmentId)}`;

      await dispatchBulkLearnerNotifications(targetLearnerIds, () => ({
        type: "assessment_assigned",
        title: "New Assessment Assigned",
        body: `"${title}" is now available${dueDate ? ` (Due: ${dueDate})` : ""}. Tap to review requirements.`,
        route: "/learning-hub",
        routeParams: {
          assessmentId,
          cohortId,
          ...(moduleNumber ? { moduleNumber: String(moduleNumber) } : {}),
        },
        webLink,
        tagLabel: moduleNumber ? String(moduleNumber) : "New Assessment",
        tagTone: "info",
        highlightId: assessmentId,
        highlightType: "assigned",
        highlightTag: moduleNumber ? String(moduleNumber) : "New",
        isHighlighted: true,
        preferenceCategory: "academicAlerts",
      }));

      const learnerSnaps = await Promise.all(
        targetLearnerIds.map((uid) => db.collection("learners").doc(uid).get()),
      );

      await Promise.allSettled(
        learnerSnaps.map((lSnap) => {
          const learner = lSnap.data();
          if (!isValidEmail(learner?.email)) return Promise.resolve();

          const params: EmailTemplateParams = {
            title: "New Assessment Available",
            subtitle: title,
            recipientName: learner!.fullName || "Learner",
            bodyHtml: `<p>A new assessment <strong>${title}</strong> has been assigned to your class.</p>
                       <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; border: 1px solid #e2e8f0; border-left: 4px solid #073f4e; margin: 20px 0;">
                          <p style="margin: 0; color: #475569;">
                            ${availableFrom ? `<b>Scheduled Start:</b> ${availableFrom}<br/>` : ""}
                            ${dueDate ? `<b>Submission Deadline:</b> ${dueDate}` : ""}
                          </p>
                       </div>`,
            ctaText: "Go to Assessment",
            ctaLink: `${APP_URL}${webLink}`,
            showStepIndicator: false,
          };

          return sendMailgunEmail({
            to: learner!.email,
            subject: `New Assessment: ${title}`,
            text: buildMlabEmailPlainText(params),
            html: buildMlabEmailHtml(params),
          });
        }),
      );
    } catch (error) {
      logger.error(`[onAssessmentCreated] Error for ${assessmentId}:`, error);
    }
  },
);

// ============================================================================
// 10. COHORT CREATED & BLOCKCHAIN CREDENTIAL MINTED (/classes & /portfolio)
// ============================================================================

export const onCohortCreated = onDocumentCreated(
  { document: "cohorts/{cohortId}", secrets: [mailgunSecret] },
  async (event) => {
    const cohort = event.data?.data();
    if (!cohort) return;

    const cohortId = event.params.cohortId;
    const {
      name = "New Cohort",
      startDate,
      endDate,
      facilitatorId,
      assessorId,
      moderatorId,
      learnerIds = [],
    } = cohort;

    try {
      const db = admin.firestore();
      const [facDoc, assDoc, modDoc] = await Promise.all([
        facilitatorId
          ? db.collection("users").doc(facilitatorId).get()
          : Promise.resolve(null),
        assessorId
          ? db.collection("users").doc(assessorId).get()
          : Promise.resolve(null),
        moderatorId
          ? db.collection("users").doc(moderatorId).get()
          : Promise.resolve(null),
      ]);

      const facilitator = facDoc?.data();
      const assessor = assDoc?.data();
      const moderator = modDoc?.data();

      if (facilitatorId) {
        await dispatchStaffNotification({
          staffUid: facilitatorId,
          type: "cohort_assigned",
          title: `Assigned as Facilitator: ${name}`,
          body: `${learnerIds.length} learners enrolled (${startDate} – ${endDate}).`,
          webLink: `/cohorts/${cohortId}`,
          tagLabel: "Facilitator",
          tagTone: "info",
          highlightId: cohortId,
        });
      }
      if (assessorId) {
        await dispatchStaffNotification({
          staffUid: assessorId,
          type: "cohort_assigned",
          title: `Assigned as Assessor: ${name}`,
          body: `You have been assigned as Assessor for ${name}.`,
          webLink: `/cohorts/${cohortId}`,
          tagLabel: "Assessor",
          tagTone: "highlight",
          highlightId: cohortId,
        });
      }
      if (moderatorId) {
        await dispatchStaffNotification({
          staffUid: moderatorId,
          type: "cohort_assigned",
          title: `Assigned as Moderator: ${name}`,
          body: `You have been assigned as Internal Moderator for ${name}.`,
          webLink: `/cohorts/${cohortId}`,
          tagLabel: "Moderator",
          tagTone: "success",
          highlightId: cohortId,
        });
      }

      if (isValidEmail(facilitator?.email)) {
        const params: EmailTemplateParams = {
          title: "Assignment: Facilitator",
          subtitle: name,
          recipientName: facilitator!.fullName,
          bodyHtml: `<p>You have been assigned as the <strong>Facilitator</strong> for <strong>${name}</strong> (${startDate} to ${endDate}, ${learnerIds.length} learners).</p>`,
          ctaText: "Open Class Register",
          ctaLink: `${APP_URL}/cohorts/${cohortId}`,
          showStepIndicator: false,
        };
        await sendMailgunEmail({
          to: facilitator!.email,
          subject: `Assignment: Facilitator for ${name}`,
          text: buildMlabEmailPlainText(params),
          html: buildMlabEmailHtml(params),
        });
      }

      if (isValidEmail(assessor?.email)) {
        const params: EmailTemplateParams = {
          title: "Assignment: Assessor",
          subtitle: name,
          recipientName: assessor!.fullName,
          bodyHtml: `<p>You have been assigned as the <strong>Assessor</strong> for <strong>${name}</strong>.</p>`,
          ctaText: "Login to Assess",
          ctaLink: `${APP_URL}/login`,
          showStepIndicator: false,
        };
        await sendMailgunEmail({
          to: assessor!.email,
          subject: `Assignment: Assessor for ${name}`,
          text: buildMlabEmailPlainText(params),
          html: buildMlabEmailHtml(params),
        });
      }

      if (isValidEmail(moderator?.email)) {
        const params: EmailTemplateParams = {
          title: "Assignment: Moderator",
          subtitle: name,
          recipientName: moderator!.fullName,
          bodyHtml: `<p>You have been assigned as the <strong>Moderator</strong> for <strong>${name}</strong>.</p>`,
          ctaText: "Login to Moderate",
          ctaLink: `${APP_URL}/login`,
          showStepIndicator: false,
        };
        await sendMailgunEmail({
          to: moderator!.email,
          subject: `Assignment: Moderator for ${name}`,
          text: buildMlabEmailPlainText(params),
          html: buildMlabEmailHtml(params),
        });
      }

      if (Array.isArray(learnerIds) && learnerIds.length > 0) {
        await dispatchBulkLearnerNotifications(learnerIds, () => ({
          type: "cohort_enrolled",
          title: "Enrolled in New Class",
          body: `You have been enrolled in "${name}". Tap to view your class workspace.`,
          route: "/classes",
          routeParams: { cohortId },
          webLink: `/portal?cohortId=${encodeURIComponent(cohortId)}`,
          tagLabel: "Class Enrolled",
          tagTone: "success",
          highlightId: cohortId,
          highlightType: "approved",
          highlightTag: name,
          isHighlighted: true,
        }));

        const learnerDocs = await Promise.all(
          learnerIds.map((id: string) =>
            db.collection("learners").doc(id).get(),
          ),
        );

        await Promise.allSettled(
          learnerDocs.map((doc) => {
            const learner = doc.data();
            if (!isValidEmail(learner?.email)) return Promise.resolve();
            const params: EmailTemplateParams = {
              title: "Enrolled in Class",
              subtitle: name,
              recipientName: learner!.fullName,
              bodyHtml: `<p>You have been enrolled in <strong>${name}</strong>.</p>
                         <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; border: 1px solid #dde4e8; border-left: 4px solid #94c73d; margin: 20px 0;">
                            <p style="margin: 0; color: #475569;"><strong>Facilitator:</strong> ${facilitator?.fullName || "TBD"}<br/><strong>Assessor:</strong> ${assessor?.fullName || "TBD"}</p>
                         </div>`,
              ctaText: "Access Learner Portal",
              ctaLink: `${APP_URL}/portal`,
              showStepIndicator: false,
            };
            return sendMailgunEmail({
              to: learner!.email,
              subject: `Enrolled: ${name}`,
              text: buildMlabEmailPlainText(params),
              html: buildMlabEmailHtml(params),
            });
          }),
        );
      }
    } catch (error) {
      logger.error(`[onCohortCreated] Error on ${cohortId}:`, error);
    }
  },
);

export const onLearnerBlockchainVerified = onDocumentUpdated(
  { document: "learners/{learnerId}", secrets: [mailgunSecret] },
  async (event) => {
    const beforeData = event.data?.before.data();
    const afterData = event.data?.after.data();
    if (!beforeData || !afterData) return;

    if (!beforeData.isBlockchainVerified && afterData.isBlockchainVerified) {
      const learnerId = event.params.learnerId;
      const { email, fullName, verificationCode } = afterData;
      const qualName = afterData.qualification?.name || "Qualification";

      await dispatchLearnerNotification({
        learnerIdOrUid: afterData.authUid || learnerId,
        type: "credential_minted",
        title: "Official Credential Minted",
        body: `Your Statement of Results for "${qualName}" is now blockchain-verified${
          verificationCode ? ` (ID: ${verificationCode})` : ""
        }.`,
        route: "/portfolio",
        routeParams: {
          ...(verificationCode
            ? { verificationCode: String(verificationCode) }
            : {}),
        },
        webLink: verificationCode ? `/sor/${verificationCode}` : "/portal",
        tagLabel: "Blockchain Verified",
        tagTone: "success",
        highlightId: verificationCode || learnerId,
        highlightType: "credential",
        highlightTag: verificationCode || "Verified",
        isHighlighted: true,
      });

      if (isValidEmail(email) && verificationCode) {
        const params: EmailTemplateParams = {
          title: "Official Credential Minted",
          subtitle: qualName,
          recipientName: fullName || "Learner",
          bodyHtml: `<p>Your official Statement of Results for <strong>${qualName}</strong> has been minted to the blockchain.</p>
                     <div style="background-color: #f0fdf4; padding: 15px; border-radius: 6px; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; margin: 20px 0;">
                        <p style="margin: 0; color: #166534;"><strong>Verification ID:</strong> ${verificationCode}</p>
                     </div>`,
          ctaText: "View Official Credential",
          ctaLink: `${APP_URL}/sor/${verificationCode}`,
          showStepIndicator: false,
        };

        await sendMailgunEmail({
          to: email,
          subject: `Official Credential Minted: ${qualName}`,
          text: buildMlabEmailPlainText(params),
          html: buildMlabEmailHtml(params),
        }).catch((err) =>
          logger.error("[onLearnerBlockchainVerified] Email failed:", err),
        );
      }
    }
  },
);

// ============================================================================
// 11. HOLIDAY GOODWILL SCHEDULED PUSH & IN-APP NOTIFICATION
// ============================================================================

export const sendHolidayGoodwill = onSchedule(
  {
    schedule: "0 8 * * *",
    timeZone: "Africa/Johannesburg",
    secrets: [openAISecret],
  },
  async () => {
    try {
      const sastNow = new Date(Date.now() + 2 * 60 * 60 * 1000);
      const year = sastNow.getUTCFullYear();
      const todayString = `${year}-${String(sastNow.getUTCMonth() + 1).padStart(2, "0")}-${String(sastNow.getUTCDate()).padStart(2, "0")}`;

      const response = await fetch(
        `https://date.nager.at/api/v3/PublicHolidays/${year}/ZA`,
      );
      if (!response.ok) return;

      const holidays = await response.json();
      const todayHoliday = holidays.find((h: any) => h.date === todayString);
      if (!todayHoliday) return;

      const holidayName = todayHoliday.localName || todayHoliday.name;
      const apiKey = openAISecret.value();
      if (!apiKey) return;

      const openai = new OpenAI({ apiKey });
      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [
          {
            role: "user",
            content: `
              Today is ${holidayName} in South Africa.
              Write a short, inspiring push notification (under 3 sentences) for software development learners at CodeTribe acknowledging the day's significance and encouraging them to honor it by building their future in tech.
            `,
          },
        ],
      });

      const generatedMessage =
        completion.choices[0].message.content?.trim() ||
        `Happy ${holidayName}! Keep coding and building the future.`;

      const db = admin.firestore();
      const notifRef = db.collection("notifications").doc();
      const webLink = `/portal?notifId=${notifRef.id}&highlight=${notifRef.id}`;

      await notifRef.set({
        id: notifRef.id,
        recipientId: "all_learners",
        type: "holiday",
        title: `${holidayName} 🇿🇦`,
        message: generatedMessage,
        route: "/notifications",
        routeParams: {
          notifId: notifRef.id,
          highlightId: notifRef.id,
          highlightType: "broadcast",
        },
        webLink,
        link: webLink,
        tagLabel: "Public Holiday 🇿🇦",
        tagTone: "success",
        highlightId: notifRef.id,
        highlightType: "broadcast",
        highlightTag: holidayName,
        isHighlighted: true,
        read: false,
        isRead: false,
        _dispatchedByServer: true,
        createdAt: FieldValue.serverTimestamp(),
        timestamp: FieldValue.serverTimestamp(),
      });

      const fcmData = toFcmStringData({
        notifId: notifRef.id,
        type: "holiday",
        route: "/notifications",
        webLink,
        tagLabel: "Public Holiday 🇿🇦",
        tagTone: "success",
        highlightId: notifRef.id,
        highlightType: "broadcast",
        highlightTag: holidayName,
        isHighlighted: "true",
      });

      const baseMsg = buildPlatformFcmBase({
        title: `${holidayName} 🇿🇦`,
        body: generatedMessage,
        webLink,
        dataPayload: fcmData,
        threadId: "holiday_goodwill",
        isHighlighted: true,
      });

      await admin.messaging().send({
        condition: `'all_learners_prod' in topics || 'all_learners_beta' in topics`,
        ...baseMsg,
      });
    } catch (error) {
      logger.error("[sendHolidayGoodwill] Error:", error);
    }
  },
);

// ============================================================================
// 12. LEAVE STATUS & KIOSK ATTENDANCE SCANS (/leave-requests & /attendance-history)
// ============================================================================

export const onLeaveStatusChanged = onDocumentUpdated(
  { document: "leave_requests/{requestId}", region: "us-central1" },
  async (event) => {
    const beforeData = event.data?.before.data();
    const afterData = event.data?.after.data();
    if (!beforeData || !afterData) return;

    const prevStatus = String(beforeData.status || "")
      .trim()
      .toLowerCase();
    const nextStatus = String(afterData.status || "").trim();
    const nextLower = nextStatus.toLowerCase();

    if (
      prevStatus !== "pending" ||
      (nextLower !== "approved" && nextLower !== "declined")
    ) {
      return;
    }

    const requestId = event.params.requestId;
    const isApproved = nextLower === "approved";
    const learnerTarget = String(
      afterData.authUid || afterData.learnerId || "",
    ).trim();
    if (!learnerTarget) return;

    const leaveType = String(afterData.type || "Leave").trim();
    const reviewerNote = stripHtmlToPlain(
      afterData.facilitatorNote || afterData.rejectionReason,
    );

    await dispatchLearnerNotification({
      learnerIdOrUid: learnerTarget,
      type: isApproved ? "leave_approved" : "leave_declined",
      title: `Leave Request ${isApproved ? "Approved" : "Declined"}`,
      body: `Your ${leaveType} request was ${nextLower} by your facilitator.${
        reviewerNote ? ` Note: "${reviewerNote.slice(0, 110)}"` : ""
      }`,
      route: "/leave-requests",
      routeParams: { requestId },
      webLink: `/portal?tab=leave&requestId=${encodeURIComponent(requestId)}&highlight=${encodeURIComponent(requestId)}`,
      tagLabel: isApproved ? "Leave Approved" : "Leave Declined",
      tagTone: isApproved ? "success" : "danger",
      highlightId: requestId,
      highlightType: isApproved ? "approved" : "declined",
      highlightTag: leaveType,
      isHighlighted: true,
      preferenceCategory: "attendanceAlerts",
      extraFirestoreFields: { requestId, leaveType, status: nextStatus },
    });
  },
);

export const onScanLogged = onDocumentCreated(
  { document: "live_attendance_scans/{scanId}", region: "us-central1" },
  async (event) => {
    const scanData = event.data?.data();
    if (!scanData) return;

    const scanId = event.params.scanId;
    const learnerTarget = String(
      scanData.authUid || scanData.learnerId || "",
    ).trim();
    if (!learnerTarget) return;

    const isManual = String(scanData.method || "").toLowerCase() === "manual";
    const dateString = String(
      scanData.dateString || new Date().toISOString().split("T")[0],
    );

    await dispatchLearnerNotification({
      learnerIdOrUid: learnerTarget,
      type: "scan",
      title: isManual ? "Manual Attendance Logged" : "Attendance Scan Recorded",
      body: isManual
        ? `Your facilitator manually recorded your attendance for ${dateString}.`
        : `Your campus kiosk scan for ${dateString} was recorded.`,
      route: "/attendance-history",
      routeParams: { scanId, date: dateString },
      webLink: `/portal?tab=attendance&date=${encodeURIComponent(dateString)}&highlight=${encodeURIComponent(scanId)}`,
      tagLabel: isManual ? "Manual Register" : "Kiosk Check-In",
      tagTone: "success",
      highlightId: dateString,
      highlightType: "attendance",
      highlightTag: dateString,
      isHighlighted: isManual,
      sendPush: isManual,
      preferenceCategory: "attendanceAlerts",
      extraFirestoreFields: {
        scanId,
        dateString,
        cohortId: scanData.cohortId || null,
      },
    });
  },
);

// ============================================================================
// WORKPLACE LOGBOOKS: MISSED DAILY LOG SWEEPER (MON–FRI 18:00 SAST)
// ============================================================================

export const sweepMissedWorkplaceLogbooks = onSchedule(
  {
    schedule: "0 18 * * 1-5",
    timeZone: "Africa/Johannesburg",
    region: "us-central1",
    timeoutSeconds: 180,
    memory: "256MiB",
  },
  async () => {
    try {
      const now = new Date();
      const sastDate = new Date(now.getTime() + 2 * 60 * 60 * 1000);
      const year = sastDate.getUTCFullYear();
      const todayStr = `${year}-${String(sastDate.getUTCMonth() + 1).padStart(2, "0")}-${String(sastDate.getUTCDate()).padStart(2, "0")}`;

      // 1. Skip SA Public Holidays
      try {
        const res = await fetch(
          `https://date.nager.at/api/v3/PublicHolidays/${year}/ZA`,
        );
        if (res.ok) {
          const holidays = await res.json();
          if (
            Array.isArray(holidays) &&
            holidays.some((h: any) => h.date === todayStr)
          ) {
            return;
          }
        }
      } catch {}

      // 2. Fetch active workplace placements
      const placementsSnap = await admin
        .firestore()
        .collection("placements")
        .where("status", "in", ["active", "placed", "in_progress"])
        .get();

      if (placementsSnap.empty) return;

      // 3. Fetch today's submitted workplace logs & approved leave requests in parallel
      const [todayLogsSnap, approvedLeavesSnap] = await Promise.all([
        admin
          .firestore()
          .collection("workplace_logs")
          .where("dateString", "==", todayStr)
          .get(),
        admin
          .firestore()
          .collection("leave_requests")
          .where("status", "==", "Approved")
          .get(),
      ]);

      const loggedLearnerIds = new Set<string>();
      todayLogsSnap.docs.forEach((d) => {
        const data = d.data();
        if (data.learnerId) loggedLearnerIds.add(String(data.learnerId).trim());
        if (data.authUid) loggedLearnerIds.add(String(data.authUid).trim());
      });

      const onLeaveIds = new Set<string>();
      approvedLeavesSnap.docs.forEach((d) => {
        const lv = d.data();
        const start = String(lv.startDate || lv.date || "").split("T")[0];
        const end = String(lv.endDate || lv.startDate || lv.date || "").split(
          "T",
        )[0];
        if (start && end && todayStr >= start && todayStr <= end) {
          if (lv.learnerId) onLeaveIds.add(String(lv.learnerId).trim());
          if (lv.authUid) onLeaveIds.add(String(lv.authUid).trim());
        }
      });

      const formattedDate = sastDate.toLocaleDateString("en-ZA", {
        weekday: "short",
        day: "numeric",
        month: "short",
      });

      const tasks: Promise<unknown>[] = [];

      for (const docSnap of placementsSnap.docs) {
        const p = docSnap.data();
        const rawLearnerId = String(p.learnerId || "").trim();
        const authUid = String(p.authUid || "").trim();
        const cleanId = rawLearnerId.includes("_")
          ? rawLearnerId.split("_")[1]
          : rawLearnerId;

        const candidates = [rawLearnerId, cleanId, authUid].filter(Boolean);
        if (candidates.length === 0) continue;

        const hasLogged = candidates.some((id) => loggedLearnerIds.has(id));
        const isOnLeave = candidates.some((id) => onLeaveIds.has(id));
        if (hasLogged || isOnLeave) continue;

        const targetRecipient = authUid || cleanId || rawLearnerId;
        const missedKey = `${docSnap.id}_${todayStr}`;

        tasks.push(
          dispatchLearnerNotification({
            learnerIdOrUid: targetRecipient,
            type: "workplace_log_missed",
            title: "Missed Workplace Logbook",
            body: `You haven't submitted your workplace logbook for ${formattedDate}. Tap to log your shift hours and tasks now.`,
            route: "/workplace-log-form",
            routeParams: {
              dateString: todayStr,
              placementId: docSnap.id,
              mode: "missed_backfill",
            },
            webLink: `/portal?tab=attendance&sub=logbook&date=${encodeURIComponent(todayStr)}&highlight=${encodeURIComponent(missedKey)}`,
            tagLabel: "Missed Logbook",
            tagTone: "danger",
            highlightId: missedKey,
            highlightType: "workplace_log",
            highlightTag: `Missed · ${formattedDate}`,
            isHighlighted: true,
            preferenceCategory: "workplaceLogs",
          }),
        );
      }

      await Promise.allSettled(tasks);
    } catch (error) {
      logger.error("[sweepMissedWorkplaceLogbooks] Error:", error);
    }
  },
);

// ============================================================================
// CONTENT STUDIO: STRICT TIMELINE ASSIGNMENT, REMINDERS & OVERDUE SWEEPER
// ============================================================================

interface TimelineItem {
  itemId: string;
  title: string;
  itemType: "video" | "lesson" | "project" | "checkpoint";
  dueAtIso: string;
  dueMs: number;
  moduleId?: string;
}

function extractStrictTimelineItems(
  containerData: Record<string, any>,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  const hasStrictFlag = Boolean(
    containerData.strictTimelines ||
    containerData.enforceDeadlines ||
    containerData.timelineMode === "strict",
  );

  const pushIfValid = (
    raw: any,
    fallbackType: TimelineItem["itemType"],
    moduleId?: string,
  ) => {
    if (!raw || typeof raw !== "object") return;
    const rawDue =
      raw.dueDate ||
      raw.deadlineAt ||
      raw.strictDeadline ||
      raw.targetDate ||
      null;
    if (!rawDue && !hasStrictFlag) return;
    if (!rawDue) return;

    const dueMs =
      typeof rawDue?.toMillis === "function"
        ? rawDue.toMillis()
        : new Date(rawDue).getTime();
    if (isNaN(dueMs)) return;

    const kindStr = String(
      raw.type || raw.contentType || fallbackType,
    ).toLowerCase();
    const itemType: TimelineItem["itemType"] = kindStr.includes("video")
      ? "video"
      : kindStr.includes("project") || kindStr.includes("assignment")
        ? "project"
        : kindStr.includes("quiz") || kindStr.includes("checkpoint")
          ? "checkpoint"
          : "lesson";

    const itemId = String(raw.id || raw.lessonId || raw.blockId || "").trim();
    if (!itemId) return;

    items.push({
      itemId,
      title: String(raw.title || raw.name || "Learning Activity").trim(),
      itemType,
      dueAtIso: new Date(dueMs).toISOString(),
      dueMs,
      moduleId,
    });
  };

  // Scan top-level lessons/blocks and nested modules -> lessons/blocks
  const modules = Array.isArray(containerData.modules)
    ? containerData.modules
    : [];
  for (const mod of modules) {
    const modId = String(mod.id || "").trim();
    pushIfValid(mod, "lesson", modId);
    const lessons = Array.isArray(mod.lessons) ? mod.lessons : [];
    for (const lesson of lessons) {
      pushIfValid(lesson, "lesson", modId);
      const blocks = Array.isArray(lesson.blocks) ? lesson.blocks : [];
      for (const blk of blocks) {
        pushIfValid(blk, "lesson", modId);
      }
    }
  }

  const topLessons = Array.isArray(containerData.lessons)
    ? containerData.lessons
    : [];
  for (const lesson of topLessons) {
    pushIfValid(lesson, "lesson");
  }

  return items;
}

export const onContentTimelineDeployed = onDocumentWritten(
  { document: "content_containers/{containerId}", region: "us-central1" },
  async (event) => {
    const afterSnap = event.data?.after;
    if (!afterSnap?.exists) return;

    const beforeData = event.data?.before.data() || {};
    const afterData = afterSnap.data() || {};
    const containerId = event.params.containerId;

    const beforeCohorts = new Set<string>(
      Array.isArray(beforeData.assignedCohortIds)
        ? beforeData.assignedCohortIds
        : [],
    );
    const afterCohorts: string[] = Array.isArray(afterData.assignedCohortIds)
      ? afterData.assignedCohortIds
      : [];

    const newlyAssignedCohorts = afterCohorts.filter(
      (c) => c && !beforeCohorts.has(c),
    );
    if (newlyAssignedCohorts.length === 0) return;

    const timelineItems = extractStrictTimelineItems(afterData);
    if (timelineItems.length === 0) return;

    const packageTitle = String(afterData.title || "Course Content").trim();
    const earliestItem = [...timelineItems].sort(
      (a, b) => a.dueMs - b.dueMs,
    )[0];
    const firstDueLabel = new Date(earliestItem.dueMs).toLocaleDateString(
      "en-ZA",
      {
        day: "numeric",
        month: "short",
      },
    );

    for (const cohortId of newlyAssignedCohorts) {
      const enrollSnap = await admin
        .firestore()
        .collection("enrollments")
        .where("cohortId", "==", cohortId)
        .where("status", "in", ["active", "in-progress"])
        .get();

      const learnerIds = enrollSnap.docs
        .map((d) => String(d.data().learnerId || "").trim())
        .filter(Boolean);

      await dispatchBulkLearnerNotifications(learnerIds, () => ({
        type: "content_timeline_assigned",
        title: "Strict Timeline Content Assigned",
        body: `"${packageTitle}" has ${timelineItems.length} timed milestone(s). First deadline: ${firstDueLabel}.`,
        route: "/learning-hub",
        routeParams: {
          containerId,
          cohortId,
          lessonId: earliestItem.itemId,
          itemType: earliestItem.itemType,
        },
        webLink: `/portal?tab=learning&containerId=${encodeURIComponent(containerId)}&highlight=${encodeURIComponent(earliestItem.itemId)}`,
        tagLabel: "Strict Timeline",
        tagTone: "warning",
        highlightId: earliestItem.itemId,
        highlightType: "content_timeline",
        highlightTag: `Due ${firstDueLabel}`,
        isHighlighted: true,
        preferenceCategory: "academicAlerts",
      }));
    }
  },
);

export const enforceContentTimelines = onSchedule(
  {
    schedule: "every 1 hours",
    timeZone: "Africa/Johannesburg",
    region: "us-central1",
    timeoutSeconds: 240,
    memory: "512MiB",
  },
  async () => {
    try {
      const nowMs = Date.now();
      const twentyFourHoursMs = 24 * 60 * 60 * 1000;

      const containersSnap = await admin
        .firestore()
        .collection("content_containers")
        .where("status", "in", ["published", "active"])
        .get();

      if (containersSnap.empty) return;

      for (const docSnap of containersSnap.docs) {
        const container = docSnap.data();
        const containerId = docSnap.id;
        const cohortIds: string[] = Array.isArray(container.assignedCohortIds)
          ? container.assignedCohortIds
          : [];
        if (cohortIds.length === 0) continue;

        const timelineItems = extractStrictTimelineItems(container);
        if (timelineItems.length === 0) continue;

        const alertsSent: Record<string, boolean> =
          container.timelineAlertsSent || {};
        const alertsToMark: Record<string, boolean> = {};

        for (const cohortId of cohortIds) {
          const enrollSnap = await admin
            .firestore()
            .collection("enrollments")
            .where("cohortId", "==", cohortId)
            .where("status", "in", ["active", "in-progress"])
            .get();

          const learnerIds = enrollSnap.docs
            .map((d) => String(d.data().learnerId || "").trim())
            .filter(Boolean);
          if (learnerIds.length === 0) continue;

          // Load progress records for this container
          const progressSnap = await admin
            .firestore()
            .collection("learner_content_progress")
            .where("containerId", "==", containerId)
            .get();

          const completedByLearner = new Map<string, Set<string>>();
          progressSnap.docs.forEach((pDoc) => {
            const pData = pDoc.data();
            const lKey = String(pData.learnerId || pData.authUid || "").trim();
            if (!lKey) return;
            const doneSet = completedByLearner.get(lKey) || new Set<string>();
            const completedList = Array.isArray(pData.completedItemIds)
              ? pData.completedItemIds
              : Array.isArray(pData.completedLessons)
                ? pData.completedLessons
                : [];
            completedList.forEach((id: any) => doneSet.add(String(id)));
            completedByLearner.set(lKey, doneSet);
          });

          for (const item of timelineItems) {
            const timeUntilDue = item.dueMs - nowMs;
            const isUpcoming24h =
              timeUntilDue > 0 && timeUntilDue <= twentyFourHoursMs;
            const isOverdue = timeUntilDue <= 0;

            if (!isUpcoming24h && !isOverdue) continue;

            const phase = isOverdue ? "overdue" : "reminder24h";
            const sentKey = `${cohortId}_${item.itemId}_${phase}`;
            if (alertsSent[sentKey]) continue;

            const incompleteLearners = learnerIds.filter((lId) => {
              const doneSet = completedByLearner.get(lId);
              return !doneSet || !doneSet.has(item.itemId);
            });

            if (incompleteLearners.length > 0) {
              const actionVerb =
                item.itemType === "video"
                  ? "finish watching"
                  : item.itemType === "project"
                    ? "submit"
                    : "complete";

              await dispatchBulkLearnerNotifications(
                incompleteLearners,
                () => ({
                  type: isOverdue
                    ? "content_deadline_missed"
                    : "content_deadline_soon",
                  title: isOverdue
                    ? `Overdue: ${item.title}`
                    : `Due Within 24h: ${item.title}`,
                  body: isOverdue
                    ? `Strict timeline missed to ${actionVerb} "${item.title}". Tap to complete it now.`
                    : `Less than 24 hours left to ${actionVerb} "${item.title}". Tap to open in Learning Hub.`,
                  route: "/learning-hub",
                  routeParams: {
                    containerId,
                    lessonId: item.itemId,
                    itemType: item.itemType,
                    ...(item.moduleId ? { moduleId: item.moduleId } : {}),
                  },
                  webLink: `/portal?tab=learning&containerId=${encodeURIComponent(containerId)}&highlight=${encodeURIComponent(item.itemId)}`,
                  tagLabel: isOverdue ? "Overdue" : "Due Soon",
                  tagTone: isOverdue ? "danger" : "warning",
                  highlightId: item.itemId,
                  highlightType: "content_timeline",
                  highlightTag: isOverdue ? "Deadline Missed" : "Due in <24h",
                  isHighlighted: true,
                  preferenceCategory: "academicAlerts",
                }),
              );
            }

            alertsToMark[sentKey] = true;
          }
        }

        if (Object.keys(alertsToMark).length > 0) {
          await docSnap.ref.set(
            { timelineAlertsSent: alertsToMark },
            { merge: true },
          );
        }
      }
    } catch (error) {
      logger.error("[enforceContentTimelines] Error:", error);
    }
  },
);
