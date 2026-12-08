// src/store/useStore.ts

import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { db } from "../lib/firebase";
import { getFunctions, httpsCallable } from "firebase/functions";
import {
  collection,
  doc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  where,
  writeBatch,
  getDoc,
  setDoc,
  arrayUnion,
  arrayRemove,
  onSnapshot,
} from "firebase/firestore";
import Papa from "papaparse";
import type {
  DashboardLearner,
  ProgrammeTemplate,
  Employer,
  SystemSettings,
} from "../types";
import type { UserProfile } from "../types/auth.types";
import { getAuth } from "firebase/auth";
import {
  createCohortSlice,
  type CohortSlice,
} from "./slices/cohortSlice.ts/cohortSlice";
import { generateSorId } from "../pages/utils/validation";
import type { EcosystemSliceState } from "../types/ecosystem.types";
import { createEcosystemSlice } from "./slices/ecosystemSlice";
import {
  createPlacementSlice,
  type PlacementSliceState,
} from "./slices/placementSlice";
import {
  createAssessmentsSlice,
  type AssessmentsSlice,
} from "./slices/assessmentsSlice";

const now = () => new Date().toISOString();

export interface EnrollmentRecord {
  cohortId: string;
  programmeId: string;
  status: "active" | "dropped" | "completed";
  dateAssigned: string;
  exitDate?: string | null;
  exitReason?: string;
}

export type StaffRole =
  | "admin"
  | "facilitator"
  | "assessor"
  | "moderator"
  | "mentor"
  | "assistant_facilitator"
  | "support_facilitator";

export interface StaffMember {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  secondaryRoles?: StaffRole[];
  phone?: string;
  authUid: string;
  assessorRegNumber?: string;
  employerId?: string;
  status?: "active" | "archived";
  createdAt?: string;
  updatedAt?: string;
}

export interface AttendanceRecord {
  id?: string;
  cohortId: string;
  date: string;
  facilitatorId: string;
  presentLearners: string[];
  notes?: string;
}

export interface GrievanceRecord {
  id: string;
  learnerName: string;
  cohortId: string;
  dateLogged: string;
  type: "appeal" | "complaint";
  status: "open" | "under_review" | "resolved";
  description: string;
}

export interface ActiveExport {
  requestId: string;
  learnerId: string;
  progress: number;
  progressMessage: string;
  status: "pending" | "processing" | "completed" | "error";
  downloadUrl?: string;
  errorMessage?: string;
}

const PROFILE_KEYS = [
  "fullName",
  "firstName",
  "lastName",
  "idNumber",
  "dateOfBirth",
  "email",
  "phone",
  "mobile",
  "profilePhotoUrl",
  "profileCompleted",
  "authUid",
  "uid",
  "authStatus",
  "demographics",
  "cohortId",
  "campusId",
  "qualification",
  "uploadedDocuments",
  "documentHistory",
  "complianceDocs",
  "nextOfKin",
  "sameAsResidential",
];

// Helper to scrub undefined values before Firestore writes
const sanitizeForFirestore = (obj: any): any => {
  if (obj === undefined) return "";
  if (obj === null) return null;
  if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
  if (typeof obj === "object") {
    const cleaned: any = {};
    for (const key in obj) {
      cleaned[key] =
        obj[key] === undefined ? "" : sanitizeForFirestore(obj[key]);
    }
    return cleaned;
  }
  return obj;
};

// STUDENT ID GENERATOR
export const generateStudentId = (cohortId: string, enrollmentId: string) => {
  const dynamicPrefix =
    cohortId && cohortId.length > 2
      ? cohortId
          .replace(/[^a-zA-Z0-9]/g, "")
          .slice(0, 4)
          .toUpperCase()
      : "CODE";
  return `${dynamicPrefix}-CT-${enrollmentId.slice(-6).toUpperCase()}`;
};

interface StoreState
  extends
    CohortSlice,
    EcosystemSliceState,
    PlacementSliceState,
    AssessmentsSlice {
  user: UserProfile | null;
  loading: boolean;
  setUser: (user: UserProfile | null) => void;
  setLoading: (loading: boolean) => void;
  refreshUser: () => Promise<void>;

  // --- LEARNERS SLICE ---
  learners: DashboardLearner[];
  stagingLearners: DashboardLearner[];
  learnersLoading: boolean;
  learnersError: string | null;
  learnersLastFetched: number | null;

  clearUser: () => void;

  fetchLearners: (force?: boolean) => Promise<void>;
  fetchStagingLearners: () => Promise<void>;

  approveStagingLearners: (
    learners: DashboardLearner[],
    mode?: "standard" | "shadow" | "offline",
  ) => Promise<void>;

  inviteLearner: (learner: DashboardLearner) => Promise<void>;
  discardStagingLearners: (ids: string[]) => Promise<void>;

  settings: SystemSettings | null;
  fetchSettings: () => Promise<void>;

  updateSettings: (updates: Partial<SystemSettings>) => Promise<void>;

  addLearner: (
    learner: Omit<
      DashboardLearner,
      | "id"
      | "learnerId"
      | "enrollmentId"
      | "createdAt"
      | "createdBy"
      | "updatedAt"
      | "updatedBy"
    >,
  ) => Promise<void>;
  updateLearner: (
    id: string,
    updates: Partial<DashboardLearner>,
  ) => Promise<void>;
  archiveLearner: (id: string) => Promise<void>;
  deleteLearnerPermanent: (
    id: string,
    audit: { reason: string; adminId: string; adminName: string },
  ) => Promise<void>;
  restoreLearner: (id: string) => Promise<void>;
  dropLearner: (id: string, reason: string) => Promise<void>;
  archiveCohort: (year: string) => Promise<{ count: number }>;

  // RELATIONAL ACTIONS
  enrollLearnerInCohort: (
    learnerId: string,
    cohortId: string,
    programmeId: string,
  ) => Promise<void>;
  dropLearnerFromCohort: (
    learnerId: string,
    cohortId: string,
    reason: string,
  ) => Promise<void>;

  // --- PROGRAMMES SLICE ---
  programmes: ProgrammeTemplate[];
  programmesLoading: boolean;
  programmesError: string | null;
  programmesLastFetched: number | null;
  fetchProgrammes: (force?: boolean) => Promise<void>;
  addProgramme: (
    programme: Omit<
      ProgrammeTemplate,
      "id" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy"
    >,
  ) => Promise<void>;
  updateProgramme: (
    id: string,
    updates: Partial<ProgrammeTemplate>,
  ) => Promise<void>;
  archiveProgramme: (id: string) => Promise<void>;

  // --- STAFF SLICE ---
  staff: StaffMember[];
  staffLoading: boolean;
  staffError: string | null;
  fetchStaff: (force?: boolean) => Promise<void>;
  addStaff: (staff: Omit<StaffMember, "id" | "createdAt">) => Promise<void>;
  updateStaff: (id: string, updates: Partial<StaffMember>) => Promise<void>;
  deleteStaff: (id: string) => Promise<void>;
  updateStaffProfile: (uid: string, updates: any) => Promise<void>;

  // --- BULK IMPORT ACTIONS ---
  importUnifiedLearners: (
    file: File,
  ) => Promise<{ success: number; errors: string[] }>;
  importProgrammesFromCSV: (
    file: File,
  ) => Promise<{ success: number; errors: string[] }>;

  assignAssessmentToLearner: (
    assessmentTemplate: any,
    learner: DashboardLearner,
  ) => Promise<string>;

  employers: Employer[];
  fetchEmployers: () => Promise<void>;

  updateLearnerPlacement: (
    enrollmentId: string,
    employerId: string,
    mentorId: string,
  ) => Promise<void>;

  // --- WORKPLACE MENTOR DATA ---
  assessments: any[];
  submissions: any[];
  enrollments: any[];
  fetchAssessments: () => Promise<void>;
  fetchSubmissions: () => Promise<void>;
  fetchEnrollments: () => Promise<void>;

  // AD-HOC CERTIFICATE STUDIO HISTORY
  adHocCertificates: any[];
  fetchAdHocCertificates: (force?: boolean) => Promise<void>;

  certificateGroups: any[];
  fetchCertificateGroups: (force?: boolean) => Promise<void>;
  createCertificateGroup: (name: string) => Promise<void>;

  renameCertificateGroup: (id: string, newName: string) => Promise<void>;

  leaveRequests: any[];
  isFetchingLeaves: boolean;
  fetchFacilitatorLeaveRequests: (facilitatorId: string) => Promise<void>;
  updateLeaveStatus: (
    requestId: string,
    status: "Approved" | "Declined",
    reviewerData?: { reviewedBy: string; reviewedByName: string },
  ) => Promise<void>;

  // --- QMS & COMPLIANCE SLICE ---
  rawEnrollments: any[];
  rawSubmissions: any[];
  rawGrievances: GrievanceRecord[];
  policySignerIds: string[];
  activeExports: Record<string, ActiveExport>;
  isComplianceLoading: boolean;

  subscribeComplianceData: (selectedCohortId?: string) => () => void;
  subscribePoeExports: () => () => void;
}

export const useStore = create<StoreState>()(
  immer((set, get, api) => ({
    ...createCohortSlice(set, get, api),
    ...createEcosystemSlice(set as any, get, api as any),
    ...createPlacementSlice(set as any, get, api as any),
    ...createAssessmentsSlice(set as any, get, api as any),

    user: null,
    loading: true,
    setUser: (user) => set({ user }),
    setLoading: (loading) => set({ loading }),

    clearUser: () => set({ user: null }),

    refreshUser: async () => {
      const currentUser = get().user;
      if (!currentUser?.uid) return;
      try {
        const userDoc = await getDoc(doc(db, "users", currentUser.uid));
        if (userDoc.exists()) {
          const data = userDoc.data();
          const updatedProfile: UserProfile = {
            ...currentUser,
            fullName: data.fullName || currentUser.fullName,
            role: data.role || currentUser.role,
            profileCompleted: data.profileCompleted === true,
          };
          set({ user: updatedProfile });
        }
      } catch (error) {
        console.error("Store: Failed to refresh user data", error);
      }
    },

    // AD-HOC CERTIFICATE STUDIO HISTORY FETCH
    adHocCertificates: [],
    fetchAdHocCertificates: async (force = false) => {
      const { adHocCertificates } = get();
      if (!force && adHocCertificates.length > 0) return;

      try {
        const q = query(
          collection(db, "ad_hoc_certificates"),
          orderBy("createdAt", "desc"),
        );
        const snap = await getDocs(q);
        const history = snap.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
        set({ adHocCertificates: history });
      } catch (error) {
        console.error("Failed to load ad-hoc certificates:", error);
      }
    },
    certificateGroups: [],
    fetchCertificateGroups: async (force = false) => {
      const { certificateGroups } = get();
      if (!force && certificateGroups.length > 0) return;

      try {
        const q = query(
          collection(db, "certificate_groups"),
          orderBy("createdAt", "desc"),
        );
        const snap = await getDocs(q);
        set({
          certificateGroups: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
        });
      } catch (error) {
        console.error("Group Fetch Error:", error);
      }
    },
    createCertificateGroup: async (name: string) => {
      const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
      try {
        await addDoc(collection(db, "certificate_groups"), {
          name,
          createdBy: USER_ID,
          createdAt: new Date().toISOString(),
        });
        await get().fetchCertificateGroups(true);
      } catch (error) {
        console.error("Failed to create folder", error);
        throw error;
      }
    },
    renameCertificateGroup: async (id: string, newName: string) => {
      try {
        await updateDoc(doc(db, "certificate_groups", id), {
          name: newName,
          updatedAt: new Date().toISOString(),
        });
        await get().fetchCertificateGroups(true);
      } catch (error) {
        console.error("Failed to rename folder", error);
        throw error;
      }
    },

    // --- QMS & COMPLIANCE SLICE IMPLEMENTATION ---
    rawEnrollments: [],
    rawSubmissions: [],
    rawGrievances: [],
    policySignerIds: [],
    activeExports: {},
    isComplianceLoading: true,

    subscribeComplianceData: (selectedCohortId = "ALL") => {
      set({ isComplianceLoading: true });

      const handleErr = (colName: string, err: any) => {
        console.warn(`[Compliance Listener] '${colName}' query warning:`, err);
        set({ isComplianceLoading: false });
      };

      // 1. Enrollments Listener with Diagnostic Logging
      const unsubEnrollments = onSnapshot(
        collection(db, "enrollments"),
        (snap) => {
          const raw = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

          // 🔍 DIAGNOSTIC LOG: Inspect raw enrollment records and statuses
          const droppedInEnrollments = raw.filter((r: any) =>
            [
              "dropped",
              "withdrawn",
              "terminated",
              "archived",
              "inactive",
            ].includes(
              String(r.status || "")
                .toLowerCase()
                .trim(),
            ),
          );

          // console.log(
          //   "🔍 [useStore -> subscribeComplianceData] rawEnrollments:",
          //   {
          //     totalEnrollments: raw.length,
          //     droppedInEnrollmentsCount: droppedInEnrollments.length,
          //     sampleStatuses: raw.slice(0, 10).map((r: any) => ({
          //       id: r.id,
          //       learnerId: r.learnerId || r.userId,
          //       cohortId: r.cohortId,
          //       status: r.status,
          //     })),
          //   },
          // );

          set({ rawEnrollments: raw, isComplianceLoading: false });
        },
        (err) => handleErr("enrollments", err),
      );

      // 2. Submissions Listener
      let submissionsQuery = collection(db, "learner_submissions") as any;
      if (selectedCohortId !== "ALL") {
        submissionsQuery = query(
          submissionsQuery,
          where("cohortId", "==", selectedCohortId),
        );
      }

      const unsubSubmissions = onSnapshot(
        submissionsQuery,
        (snap) => {
          const subs = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
          set({ rawSubmissions: subs, isComplianceLoading: false });
        },
        (err) => handleErr("learner_submissions", err),
      );

      // 3. Grievances Listener
      const qGrievances = query(
        collection(db, "assessment_appeals"),
        orderBy("createdAt", "desc"),
      );
      const unsubGrievances = onSnapshot(
        qGrievances,
        (snap) => {
          const parsedGrievances: GrievanceRecord[] = [];
          snap.docs.forEach((docSnap) => {
            const data = docSnap.data();
            parsedGrievances.push({
              id: data.referenceId || docSnap.id.substring(0, 8).toUpperCase(),
              learnerName: data.learnerName || "Unknown Learner",
              cohortId: data.cohortId || data.cohortRunId || "",
              dateLogged: data.createdAt?.toDate
                ? data.createdAt.toDate().toISOString().split("T")[0]
                : new Date().toISOString().split("T")[0],
              type: data.type || "appeal",
              status:
                data.status === "resolved"
                  ? "resolved"
                  : data.status === "under_review"
                    ? "under_review"
                    : "open",
              description:
                data.reason || data.description || "No description provided",
            });
          });
          set({ rawGrievances: parsedGrievances, isComplianceLoading: false });
        },
        (err) => handleErr("assessment_appeals", err),
      );

      // 4. Policy Signoffs Listener
      const unsubPolicies = onSnapshot(
        collection(db, "learner_policy_signoffs"),
        (snap) => {
          const signers = Array.from(
            new Set(snap.docs.map((d) => d.data().userId).filter(Boolean)),
          );
          set({ policySignerIds: signers, isComplianceLoading: false });
        },
        (err) => handleErr("learner_policy_signoffs", err),
      );

      return () => {
        unsubEnrollments();
        unsubSubmissions();
        unsubGrievances();
        unsubPolicies();
      };
    },

    subscribePoeExports: () => {
      const qPoe = query(
        collection(db, "poe_export_requests"),
        orderBy("createdAt", "desc"),
      );
      return onSnapshot(
        qPoe,
        (snap) => {
          const exportsMap: Record<string, ActiveExport> = {};
          snap.docs.forEach((docSnap) => {
            const data = docSnap.data();
            const lId = data.learnerId;
            if (lId && !exportsMap[lId]) {
              exportsMap[lId] = {
                requestId: docSnap.id,
                learnerId: lId,
                progress: data.progress || 0,
                progressMessage: data.progressMessage || "",
                status: data.status || "pending",
                downloadUrl: data.downloadUrl,
                errorMessage: data.errorMessage,
              };
            }
          });
          set((state) => ({
            activeExports: { ...exportsMap, ...state.activeExports },
          }));
        },
        (err) => console.warn("[PoE Exports Listener] Warning:", err),
      );
    },

    // --- MENTOR DATA FETCHERS ---
    assessments: [],
    submissions: [],
    enrollments: [],

    fetchAssessments: async (forceRefresh = false) => {
      const state = get() as any;
      if (!forceRefresh && state.assessments.length > 0) return;

      set({ isFetchingAssessments: true });
      try {
        const user = state.user;
        let q;

        if (user?.role === "admin" || user?.isSuperAdmin) {
          q = query(collection(db, "assessments"));
        } else {
          q = query(collection(db, "assessments"));
        }

        const snap = await getDocs(q);
        let results = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

        if (user?.role !== "admin" && !user?.isSuperAdmin) {
          results = results.filter(
            (a: any) =>
              a.createdBy === user?.uid ||
              a.facilitatorId === user?.uid ||
              (a.collaboratorIds && a.collaboratorIds.includes(user?.uid)),
          );
        }

        set({ assessments: results, isFetchingAssessments: false });
      } catch (e) {
        console.error("Error fetching assessments:", e);
        set({ isFetchingAssessments: false });
      }
    },

    fetchSubmissions: async () => {
      const role = String(get().user?.role || "").toLowerCase();
      if (!get().user || role === "learner") return;
      try {
        const snap = await getDocs(collection(db, "learner_submissions"));
        set({ submissions: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
      } catch (e) {
        console.error(e);
      }
    },

    fetchEnrollments: async () => {
      const role = String(get().user?.role || "").toLowerCase();
      if (!get().user || role === "learner") return;
      try {
        const snap = await getDocs(collection(db, "enrollments"));
        set({ enrollments: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
      } catch (e) {
        console.error(e);
      }
    },

    // ==================== EMPLOYERS SLICE ====================
    employers: [],
    fetchEmployers: async () => {
      try {
        const querySnapshot = await getDocs(collection(db, "employers"));
        const employersData = querySnapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as Employer[];

        employersData.sort((a, b) => a.name.localeCompare(b.name));
        set({ employers: employersData });
      } catch (error) {
        console.error("Error fetching employers:", error);
      }
    },

    // ==================== LEARNERS SLICE ====================
    learners: [],
    learnersLoading: false,
    learnersError: null,
    learnersLastFetched: null,

    fetchLearners: async (force = false) => {
      const { learnersLastFetched, learnersLoading, user } = get();
      const role = String(user?.role || "").toLowerCase();
      const allowedStaffRoles = new Set([
        "admin",
        "assistant_admin",
        "super_admin",
        "facilitator",
        "assistant_facilitator",
        "support_facilitator",
        "assessor",
        "moderator",
        "mentor",
        "staff",
      ]);

      if (
        !user ||
        (!allowedStaffRoles.has(role) && !(user as any).isSuperAdmin)
      ) {
        set({ learnersLoading: false });
        return;
      }

      if (
        !force &&
        learnersLastFetched &&
        Date.now() - learnersLastFetched < 5 * 60 * 1000
      )
        return;

      if (learnersLoading) return;

      set({ learnersLoading: true, learnersError: null });

      try {
        const [profilesSnap, enrollmentsSnap] = await Promise.all([
          getDocs(query(collection(db, "learners"))),
          getDocs(query(collection(db, "enrollments"))),
        ]);

        const profilesMap = new Map<string, any>();
        const combinedLearners: DashboardLearner[] = [];
        const usedProfileIds = new Set<string>();

        profilesSnap.docs.forEach((doc) => {
          profilesMap.set(doc.id, { id: doc.id, ...doc.data() });
        });

        // PROCESS THE REGISTRATION LEDGER
        enrollmentsSnap.docs.forEach((docSnap) => {
          const enrollment = docSnap.data();
          const profile = profilesMap.get(enrollment.learnerId);

          if (profile && (profile.fullName || profile.idNumber)) {
            usedProfileIds.add(profile.id);

            // 🚀 FIX: Preserve dropped/withdrawn status if either profile or enrollment is flagged
            const isProfileDropped = [
              "dropped",
              "dropped_out",
              "withdrawn",
              "terminated",
              "archived",
              "inactive",
              "cancelled",
              "discontinued",
            ].includes(
              String(profile.status || "")
                .toLowerCase()
                .trim(),
            );
            const isEnrollmentDropped = [
              "dropped",
              "dropped_out",
              "withdrawn",
              "terminated",
              "archived",
              "inactive",
              "cancelled",
              "discontinued",
            ].includes(
              String(enrollment.status || "")
                .toLowerCase()
                .trim(),
            );

            // console.log("isEnrollmentDropped: ", isEnrollmentDropped);
            // console.log("isProfileDropped: ", isProfileDropped);

            const effectiveStatus =
              isProfileDropped || isEnrollmentDropped
                ? isProfileDropped
                  ? profile.status
                  : enrollment.status
                : enrollment.status || profile.status || "active";
            // console.log("effectiveStatus: ", effectiveStatus);

            combinedLearners.push({
              ...profile,
              ...enrollment,
              status: effectiveStatus,
              id: docSnap.id,
              enrollmentId: docSnap.id,
              learnerId: profile.id,
            } as DashboardLearner);
          }
        });
        // enrollmentsSnap.docs.forEach((docSnap) => {
        //   const enrollment = docSnap.data();
        //   const profile = profilesMap.get(enrollment.learnerId);

        //   if (profile && (profile.fullName || profile.idNumber)) {
        //     usedProfileIds.add(profile.id);

        //     combinedLearners.push({
        //       ...profile,
        //       ...enrollment,
        //       id: docSnap.id,
        //       enrollmentId: docSnap.id,
        //       learnerId: profile.id,
        //     } as DashboardLearner);
        //   }
        // });

        profilesMap.forEach((profile, profileId) => {
          if (!usedProfileIds.has(profileId)) {
            if (profile.fullName || profile.idNumber) {
              combinedLearners.push({
                ...profile,
                id: profileId,
                enrollmentId: "",
                learnerId: profileId,
                cohortId: profile.cohortId || "",
              } as DashboardLearner);
            }
          }
        });

        combinedLearners.sort((a, b) => {
          const nameA = String(a.fullName || "").toLowerCase();
          const nameB = String(b.fullName || "").toLowerCase();
          return nameA.localeCompare(nameB);
        });

        set({
          learners: combinedLearners,
          learnersLoading: false,
          learnersLastFetched: Date.now(),
        });
      } catch (systemError: any) {
        if (systemError?.code === "permission-denied") {
          set({ learnersLoading: false });
          return;
        }
        console.error("Critical Failure in fetchLearners:", systemError);
        set({
          learnersError:
            systemError.message || "Failed to synchronize learner directory.",
          learnersLoading: false,
        });
        throw systemError;
      }
    },

    addLearner: async (payload) => {
      const USER_ID = getAuth().currentUser?.uid || "System";

      if (!payload.idNumber || payload.idNumber.trim() === "") {
        throw new Error(
          "Validation Error: Learner ID Number is strictly required to initialize a profile.",
        );
      }

      const learnerDocId = payload.idNumber.trim();

      try {
        const timestamp = now();
        const profileData: any = {};

        Object.keys(payload).forEach((key) => {
          if (PROFILE_KEYS.includes(key)) {
            profileData[key] = (payload as any)[key];
          }
        });

        profileData.id = learnerDocId;
        profileData.learnerId = learnerDocId;
        profileData.createdAt = timestamp;
        profileData.createdBy = USER_ID;
        profileData.updatedAt = timestamp;
        profileData.updatedBy = USER_ID;
        profileData.authStatus = "pending";
        profileData.isArchived = false;
        profileData.isDraft = false;
        profileData.cohortId = payload.cohortId || "";

        await setDoc(
          doc(db, "learners", learnerDocId),
          sanitizeForFirestore(profileData),
          { merge: true },
        );

        if (payload.cohortId && payload.cohortId !== "") {
          const batch = writeBatch(db);
          const enrollmentId = `${payload.cohortId}_${learnerDocId}`;
          const studentId = generateStudentId(payload.cohortId, enrollmentId);

          const enrollmentData = {
            id: enrollmentId,
            learnerId: learnerDocId,
            cohortId: payload.cohortId,
            qualification: payload.qualification || {},
            status: "active",
            verificationCode: (payload as any).verificationCode || studentId,
            enrolledAt: timestamp,
            updatedAt: timestamp,
            assignedBy: USER_ID,
            isArchived: false,
            practicalModules: (payload as any).practicalModules || [],
            knowledgeModules: (payload as any).knowledgeModules || [],
            workExperienceModules: (payload as any).workExperienceModules || [],
          };

          batch.set(
            doc(db, "enrollments", enrollmentId),
            sanitizeForFirestore(enrollmentData),
            { merge: true },
          );

          batch.update(doc(db, "cohorts", payload.cohortId), {
            learnerIds: arrayUnion(learnerDocId),
          });

          batch.delete(doc(db, "enrollments", `Unassigned_${learnerDocId}`));

          await batch.commit();
        }

        await get().fetchLearners(true);
        if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();

        console.log(`System: Successfully initialized profile ${learnerDocId}`);
      } catch (systemError: any) {
        console.error(" Critical Failure in addLearner:", systemError);
        throw systemError;
      }
    },

    updateLearner: async (id, updates) => {
      const CURRENT_USER_ID = getAuth().currentUser?.uid || "System";
      const timestamp = now();

      try {
        const state = get();

        let existingRow = state.learners.find(
          (l) =>
            l.id === id ||
            l.learnerId === id ||
            l.idNumber === id ||
            l.authUid === id,
        );

        if (!existingRow) {
          const docSnap = await getDoc(doc(db, "learners", id));
          if (docSnap.exists()) {
            existingRow = { id: docSnap.id, ...docSnap.data() } as any;
          }
        }

        if (!existingRow) {
          throw new ReferenceError(
            `Update Failed: Learner record with ID ${id} not found in database or local state.`,
          );
        }

        const learnerIdNumber = existingRow.idNumber || existingRow.id;
        const oldCohortId = existingRow.cohortId || "";
        const newCohortId = updates.cohortId;

        const batch = writeBatch(db);

        const profileUpdates: any = {
          updatedAt: timestamp,
          updatedBy: CURRENT_USER_ID,
        };

        Object.keys(updates).forEach((key) => {
          if (PROFILE_KEYS.includes(key)) {
            profileUpdates[key] = (updates as any)[key];
          }
        });

        batch.set(
          doc(db, "learners", learnerIdNumber),
          sanitizeForFirestore(profileUpdates),
          { merge: true },
        );

        const isCohortChanging =
          newCohortId !== undefined && newCohortId !== oldCohortId;

        if (isCohortChanging) {
          if (newCohortId && newCohortId !== "") {
            const newEnrollmentId = `${newCohortId}_${learnerIdNumber}`;
            const studentId = generateStudentId(newCohortId, newEnrollmentId);

            const newEnrollmentData = {
              ...existingRow,
              ...updates,
              id: newEnrollmentId,
              learnerId: learnerIdNumber,
              cohortId: newCohortId,
              verificationCode:
                (updates as any).verificationCode ||
                existingRow.verificationCode ||
                studentId,
              status: "active",
              enrolledAt: existingRow.createdAt || timestamp,
              updatedAt: timestamp,
              isArchived: false,
            };

            batch.set(
              doc(db, "enrollments", newEnrollmentId),
              sanitizeForFirestore(newEnrollmentData),
              { merge: true },
            );
            batch.update(doc(db, "cohorts", newCohortId), {
              learnerIds: arrayUnion(learnerIdNumber),
            });
          }

          if (oldCohortId && oldCohortId !== "") {
            const oldEnrollmentId = `${oldCohortId}_${learnerIdNumber}`;
            batch.delete(doc(db, "enrollments", oldEnrollmentId));
            batch.update(doc(db, "cohorts", oldCohortId), {
              learnerIds: arrayRemove(learnerIdNumber),
            });
          }

          batch.delete(doc(db, "enrollments", `Unassigned_${learnerIdNumber}`));
        } else if (existingRow.enrollmentId) {
          const enrollmentUpdates: any = {};
          let hasEnrollmentChanges = false;

          if (updates.status !== undefined) {
            enrollmentUpdates.status = updates.status;
            hasEnrollmentChanges = true;
          }
          if (updates.campusId !== undefined) {
            enrollmentUpdates.campusId = updates.campusId;
            hasEnrollmentChanges = true;
          }
          if (updates.qualification !== undefined) {
            enrollmentUpdates.qualification = updates.qualification;
            hasEnrollmentChanges = true;
          }
          if (updates.knowledgeModules !== undefined) {
            enrollmentUpdates.knowledgeModules = updates.knowledgeModules;
            hasEnrollmentChanges = true;
          }
          if (updates.practicalModules !== undefined) {
            enrollmentUpdates.practicalModules = updates.practicalModules;
            hasEnrollmentChanges = true;
          }
          if (updates.workExperienceModules !== undefined) {
            enrollmentUpdates.workExperienceModules =
              updates.workExperienceModules;
            hasEnrollmentChanges = true;
          }
          if (updates.trainingStartDate !== undefined) {
            enrollmentUpdates.trainingStartDate = updates.trainingStartDate;
            hasEnrollmentChanges = true;
          }
          if (updates.trainingEndDate !== undefined) {
            enrollmentUpdates.trainingEndDate = updates.trainingEndDate;
            hasEnrollmentChanges = true;
          }
          if (updates.verificationCode !== undefined) {
            enrollmentUpdates.verificationCode = updates.verificationCode;
            hasEnrollmentChanges = true;
          }
          if (updates.issueDate !== undefined) {
            enrollmentUpdates.issueDate = updates.issueDate;
            hasEnrollmentChanges = true;
          }
          if (updates.isOffline !== undefined) {
            enrollmentUpdates.isOffline = updates.isOffline;
            hasEnrollmentChanges = true;
          }

          if (hasEnrollmentChanges) {
            enrollmentUpdates.updatedAt = timestamp;
            enrollmentUpdates.updatedBy = CURRENT_USER_ID;

            batch.set(
              doc(db, "enrollments", existingRow.enrollmentId),
              sanitizeForFirestore(enrollmentUpdates),
              { merge: true },
            );
          }
        }

        await batch.commit();

        set((state) => {
          const index = state.learners.findIndex(
            (l) =>
              l.id === id ||
              l.idNumber === id ||
              l.learnerId === id ||
              l.authUid === id,
          );
          if (index !== -1) {
            state.learners[index] = {
              ...state.learners[index],
              ...updates,
              enrollmentId:
                isCohortChanging && newCohortId !== ""
                  ? `${newCohortId}_${learnerIdNumber}`
                  : state.learners[index].enrollmentId,
            };
          }
          if (
            state.user &&
            (state.user.uid === learnerIdNumber ||
              state.user.uid === existingRow.authUid)
          ) {
            Object.assign(state.user, updates);
          }
        });

        if (state.learners.length > 0) {
          await get().fetchLearners(true);
        }
        if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
      } catch (systemError: any) {
        console.error(" updateLearner Sync Failure:", systemError);
        throw systemError;
      }
    },

    enrollLearnerInCohort: async (
      learnerId: string,
      cohortId: string,
      programmeId: string,
    ) => {
      if (!cohortId || cohortId.trim() === "" || cohortId === "Unassigned") {
        throw new Error(
          "System Validation Error: A valid target Cohort Selection is strictly required for enrollment.",
        );
      }

      if (!learnerId || learnerId.trim() === "") {
        throw new Error(
          "System Validation Error: Learner Identity (learnerId) is missing.",
        );
      }

      const USER_ID = getAuth().currentUser?.uid || "System";

      try {
        const timestamp = now();
        const batch = writeBatch(db);

        const enrollmentId = `${cohortId}_${learnerId}`;
        const studentId = generateStudentId(cohortId, enrollmentId);

        const enrollmentData = {
          id: enrollmentId,
          learnerId: learnerId,
          cohortId: cohortId,
          programmeId: programmeId || "",
          status: "active",
          verificationCode: studentId,
          enrolledAt: timestamp,
          updatedAt: timestamp,
          assignedBy: USER_ID,
          isArchived: false,
        };

        batch.set(
          doc(db, "enrollments", enrollmentId),
          sanitizeForFirestore(enrollmentData),
          { merge: true },
        );

        batch.update(doc(db, "learners", learnerId), {
          cohortId: cohortId,
          updatedAt: timestamp,
          updatedBy: USER_ID,
        });

        batch.update(doc(db, "cohorts", cohortId), {
          learnerIds: arrayUnion(learnerId),
          updatedAt: timestamp,
        });

        batch.delete(doc(db, "enrollments", `Unassigned_${learnerId}`));

        await batch.commit();

        await get().fetchLearners(true);
        if ((get() as any).fetchCohorts) {
          await (get() as any).fetchCohorts();
        }

        console.log(
          `Ledger Sync Complete: Learner ${learnerId} enrolled in ${cohortId}`,
        );
      } catch (systemError: any) {
        console.error(" Critical Enrollment Failure:", {
          code: systemError.code,
          message: systemError.message,
          learnerId,
          cohortId,
        });

        throw systemError;
      }
    },

    dropLearnerFromCohort: async (
      learnerId: string,
      cohortId: string,
      reason: string,
    ) => {
      try {
        const batch = writeBatch(db);
        const timestamp = now();

        const enrollmentId = `${cohortId}_${learnerId}`;

        batch.set(
          doc(db, "enrollments", enrollmentId),
          {
            status: "dropped",
            exitDate: timestamp,
            exitReason: reason,
            updatedAt: timestamp,
          },
          { merge: true },
        );

        batch.set(
          doc(db, "learners", learnerId),
          {
            cohortId: "Unassigned",
            status: "dropped",
            updatedAt: timestamp,
          },
          { merge: true },
        );

        await batch.commit();
        await get().fetchLearners(true);
      } catch (error) {
        console.error("Error dropping learner from cohort:", error);
        throw error;
      }
    },

    assignAssessmentToLearner: async (assessmentTemplate, learner) => {
      const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
      try {
        const timestamp = now();
        const targetCohortId = learner.cohortId || "Unassigned";
        const targetHumanId = learner.learnerId || learner.id;

        const submissionData: any = {
          assessmentId: assessmentTemplate.id,
          title: assessmentTemplate.title,
          type: assessmentTemplate.type,
          moduleType: assessmentTemplate.moduleType || "knowledge",
          moduleNumber: assessmentTemplate.moduleNumber || "",
          learnerId: targetHumanId,
          authUid: learner.authUid || targetHumanId,
          enrollmentId: learner.enrollmentId || learner.id,
          cohortId: targetCohortId,
          qualificationName: learner.qualification?.name || "",
          status: "not_started",
          assignedAt: timestamp,
          marks: 0,
          totalMarks: assessmentTemplate.totalMarks || 0,
          createdAt: timestamp,
          createdBy: USER_ID,
        };

        if (
          assessmentTemplate.moduleType === "workplace" ||
          assessmentTemplate.moduleType === "qcto_workplace"
        ) {
          if (learner.mentorId) submissionData.mentorId = learner.mentorId;
          if (learner.employerId)
            submissionData.employerId = learner.employerId;
        }

        const customId = `${targetCohortId}_${targetHumanId}_${assessmentTemplate.id}`;

        await setDoc(doc(db, "learner_submissions", customId), submissionData, {
          merge: true,
        });

        return customId;
      } catch (error) {
        console.error("Assignment error:", error);
        throw error;
      }
    },

    archiveLearner: async (id: string) => {
      try {
        const existingRow = get().learners.find((l) => l.id === id);
        if (!existingRow) return;

        const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
        const enrolSnap = await getDoc(enrolRef);

        if (enrolSnap.exists()) {
          await updateDoc(enrolRef, { isArchived: true, updatedAt: now() });
        } else {
          await updateDoc(doc(db, "learners", existingRow.learnerId), {
            isArchived: true,
            updatedAt: now(),
          });
        }

        set((state) => {
          const idx = state.learners.findIndex((l) => l.id === id);
          if (idx !== -1) state.learners[idx].isArchived = true;
        });
      } catch (error) {
        console.error(error);
      }
    },

    deleteLearnerPermanent: async (id, audit) => {
      try {
        const existingRow = get().learners.find((l) => l.id === id);
        if (!existingRow)
          throw new Error("Learner record not found in local state.");

        const batch = writeBatch(db);
        const timestamp = new Date().toISOString();

        const auditRef = doc(collection(db, "audit_logs"));
        batch.set(auditRef, {
          action: "PERMANENT_DELETE",
          entityType: "LEARNER_ENROLLMENT",
          entityId: id,
          learnerName: existingRow.fullName,
          idNumber: existingRow.idNumber,
          cohortId: existingRow.cohortId,
          reason: audit.reason,
          deletedBy: audit.adminId,
          deletedByName: audit.adminName,
          deletedAt: timestamp,
          dataSnapshot: existingRow,
        });

        const enrolId = existingRow.enrollmentId || id;
        batch.delete(doc(db, "enrollments", enrolId));

        const humanId = existingRow.learnerId || id;
        batch.delete(doc(db, "learners", humanId));

        const subQ = query(
          collection(db, "learner_submissions"),
          where("enrollmentId", "==", enrolId),
        );
        const subSnap = await getDocs(subQ);
        subSnap.forEach((subDoc) => {
          batch.delete(subDoc.ref);
        });

        await batch.commit();

        set((state) => {
          state.learners = state.learners.filter((l) => l.id !== id);
        });
      } catch (error) {
        console.error("Failed to permanently delete learner:", error);
        throw error;
      }
    },

    restoreLearner: async (id: string) => {
      try {
        const existingRow = get().learners.find((l) => l.id === id);
        if (!existingRow) return;

        const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
        const enrolSnap = await getDoc(enrolRef);

        if (enrolSnap.exists()) {
          await updateDoc(enrolRef, { isArchived: false, updatedAt: now() });
        } else {
          await updateDoc(doc(db, "learners", existingRow.learnerId), {
            isArchived: false,
            updatedAt: now(),
          });
        }

        set((state) => {
          const idx = state.learners.findIndex((l) => l.id === id);
          if (idx !== -1) state.learners[idx].isArchived = false;
        });
      } catch (error) {
        console.error(error);
      }
    },

    archiveCohort: async (year: string) => {
      const { learners } = get();
      const batch = writeBatch(db);
      let count = 0;

      for (const l of learners) {
        const learnerYear = l.trainingStartDate
          ? l.trainingStartDate.substring(0, 4)
          : "";
        if (learnerYear === year && !l.isArchived) {
          const enrolRef = doc(db, "enrollments", l.enrollmentId);
          const enrolSnap = await getDoc(enrolRef);
          if (enrolSnap.exists()) {
            batch.update(enrolRef, { isArchived: true, updatedAt: now() });
          } else {
            batch.update(doc(db, "learners", l.learnerId), {
              isArchived: true,
              updatedAt: now(),
            });
          }
          count++;
        }
      }

      if (count > 0) {
        await batch.commit();
        set((state) => {
          state.learners.forEach((l) => {
            if (l.trainingStartDate?.startsWith(year)) l.isArchived = true;
          });
        });
        return { count };
      } else {
        return { count: 0 };
      }
    },

    // ==================== STAGING (DRAFTS) ====================
    stagingLearners: [],

    fetchStagingLearners: async () => {
      try {
        const q = query(
          collection(db, "staging_learners"),
          orderBy("fullName"),
        );
        const snapshot = await getDocs(q);
        const list = snapshot.docs.map(
          (doc) => ({ ...doc.data(), id: doc.id }) as DashboardLearner,
        );

        set((state) => {
          state.stagingLearners = list;
        });
      } catch (error) {
        console.error(
          "[Staging Debug] Failed to fetch staging database:",
          error,
        );
      }
    },

    approveStagingLearners: async (learnersToApprove, mode = "standard") => {
      set({ learnersLoading: true, learnersError: null });
      const USER_ID = getAuth().currentUser?.uid || "System";
      const functions = getFunctions();
      const createAccountFn = httpsCallable(functions, "createLearnerAccount");

      try {
        const batch = writeBatch(db);
        const approvedIds = new Set<string>();

        for (const l of learnersToApprove) {
          try {
            const isScientificNotation = /E\+/i.test(l.idNumber || "");

            if (
              !l.idNumber ||
              !l.fullName ||
              l.idNumber.trim() === "" ||
              l.fullName.trim() === "" ||
              isScientificNotation
            ) {
              console.warn(
                `🛑 [Approval Warning] Skipping Row! Data structure violation detected. Name: "${l.fullName}", ID: "${l.idNumber}"`,
              );
              continue;
            }

            const profileId = l.idNumber.trim();
            let trueAuthUid = profileId;
            let isNewUser = true;

            const existingRef = doc(db, "learners", profileId);
            const existingSnap = await getDoc(existingRef);

            if (existingSnap.exists()) {
              const existingData = existingSnap.data();
              trueAuthUid = existingData.authUid || profileId;
              isNewUser = false;
            }

            if (
              mode === "standard" &&
              isNewUser &&
              l.email &&
              l.email.trim() !== ""
            ) {
              try {
                const result = await createAccountFn({
                  email: l.email,
                  fullName: l.fullName,
                  role: "learner",
                  password: "TemporaryPassword123!",
                });
                const data = result.data as any;
                if (data.success && data.uid) {
                  trueAuthUid = data.uid;
                }
              } catch (authErr) {
                console.error(
                  `⚠️ Cloud function failed or timed out for ${l.email}. Continuing as pending fallback.`,
                  authErr,
                );
              }
            }

            const targetCohortId =
              l.cohortId && l.cohortId !== "Unassigned" ? l.cohortId : "";

            const profileData: any = {
              ...l,
              id: profileId,
              learnerId: profileId,
              idNumber: profileId,
              authUid: trueAuthUid,
              cohortId: targetCohortId,
              isBootcamp: mode === "shadow",
              isOffline: mode === "offline",
              updatedAt: new Date().toISOString(),
              updatedBy: USER_ID,
            };

            if (isNewUser) {
              profileData.createdAt = new Date().toISOString();
              profileData.createdBy = USER_ID;
              profileData.authStatus =
                trueAuthUid !== profileId ? "active" : "pending";
              profileData.profileCompleted = false;
            }

            batch.set(
              doc(db, "learners", profileId),
              sanitizeForFirestore(profileData),
              { merge: true },
            );

            if (targetCohortId && targetCohortId !== "") {
              const enrollmentId = `${targetCohortId}_${profileId}`;
              const studentId = generateStudentId(targetCohortId, enrollmentId);

              const enrollmentData: any = {
                id: enrollmentId,
                enrollmentId: enrollmentId,
                learnerId: profileId,
                cohortId: targetCohortId,
                qualification: l.qualification || {},
                status: "active",
                verificationCode: l.verificationCode || studentId,
                isDraft: false,
                isArchived: false,
                isBootcamp: mode === "shadow",
                isOffline: mode === "offline",
                enrolledAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                assignedBy: USER_ID,
                practicalModules: l.practicalModules || [],
                knowledgeModules: l.knowledgeModules || [],
                workExperienceModules: l.workExperienceModules || [],
              };

              batch.set(
                doc(db, "enrollments", enrollmentId),
                sanitizeForFirestore(enrollmentData),
                { merge: true },
              );

              batch.update(doc(db, "cohorts", targetCohortId), {
                learnerIds: arrayUnion(profileId),
              });
            }

            batch.delete(doc(db, "staging_learners", l.id));
            approvedIds.add(l.id);
          } catch (itemError) {
            console.error(
              `❌ [Row Fatal Error] Crash handling record ${l.idNumber || "Unknown"}:`,
              itemError,
            );
          }
        }

        await batch.commit();

        set((state) => {
          state.stagingLearners = state.stagingLearners.filter(
            (l) => !approvedIds.has(l.id),
          );
          state.learnersLoading = false;
        });

        await get().fetchLearners(true);
        if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
      } catch (systemError: any) {
        console.error(
          "❌ [Critical Batch Crash] Staging execution context broke down entirely:",
          systemError,
        );
        set({ learnersLoading: false });
        throw systemError;
      }
    },

    inviteLearner: async (learner: DashboardLearner) => {
      set((state) => {
        state.learnersLoading = true;
      });

      try {
        const functions = getFunctions();
        const createAccountFn = httpsCallable(
          functions,
          "createLearnerAccount",
        );

        const targetDocumentKey =
          learner.idNumber ||
          (learner.id?.includes("_")
            ? learner.id.split("_").pop()
            : learner.id);

        if (!targetDocumentKey) {
          throw new Error(
            "Critical Error: Missing Learner ID Number for database mapping.",
          );
        }

        const result = await createAccountFn({
          email: learner.email || learner.demographics?.learnerEmailAddress,
          fullName: learner.fullName,
          role: "learner",
          learnerId: targetDocumentKey,
          idNumber: targetDocumentKey,
        });

        const data = result.data as any;

        if (data.success) {
          const learnerRef = doc(db, "learners", targetDocumentKey);

          await updateDoc(learnerRef, {
            authStatus: "pending",
            authUid: data.uid || learner.authUid,
            invitedAt: new Date().toISOString(),
          });

          set((state) => {
            const idx = state.learners.findIndex((l) => l.id === learner.id);
            if (idx !== -1) {
              state.learners[idx].authStatus = "pending";
              if (data.uid) state.learners[idx].authUid = data.uid;
            }
            state.learnersLoading = false;
          });
        } else {
          throw new Error(data.message || "Unknown error");
        }
      } catch (error: any) {
        console.error(error);
        set((state) => {
          state.learnersLoading = false;
        });

        if (
          error.message.includes("already exists") ||
          error.message.includes("email-already-in-use")
        ) {
          throw new Error(
            "This user is already registered with that email address.",
          );
        } else {
          throw new Error(`Failed to invite: ${error.message}`);
        }
      }
    },

    discardStagingLearners: async (ids) => {
      try {
        const batch = writeBatch(db);
        ids.forEach((id) => batch.delete(doc(db, "staging_learners", id)));
        await batch.commit();
        await get().fetchStagingLearners();
      } catch (e) {
        console.error(e);
      }
    },

    settings: null,

    fetchSettings: async () => {
      try {
        const docRef = doc(db, "system_settings", "global");
        const snap = await getDoc(docRef);
        if (snap.exists()) {
          set({ settings: snap.data() as SystemSettings });
        }
      } catch (error) {
        console.error("Error fetching system settings:", error);
      }
    },

    updateSettings: async (updates: Partial<SystemSettings>) => {
      try {
        const docRef = doc(db, "system_settings", "global");
        await setDoc(docRef, updates, { merge: true });

        set((state) => {
          state.settings = {
            ...(state.settings as SystemSettings),
            ...updates,
          };
        });
      } catch (error) {
        console.error("Failed to update system settings:", error);
        throw error;
      }
    },

    // ==================== PROGRAMMES SLICE ====================
    programmes: [],
    programmesLoading: false,
    programmesError: null,
    programmesLastFetched: null,

    fetchProgrammes: async (force = false) => {
      const { programmesLastFetched, programmesLoading } = get();
      if (
        !force &&
        programmesLastFetched &&
        Date.now() - programmesLastFetched < 5 * 60 * 1000
      )
        return;
      if (programmesLoading) return;

      set({ programmesLoading: true, programmesError: null });
      try {
        const q = query(collection(db, "programmes"), orderBy("name"));
        const snapshot = await getDocs(q);
        const programmes = snapshot.docs.map(
          (doc) => ({ ...doc.data(), id: doc.id }) as ProgrammeTemplate,
        );
        set({
          programmes,
          programmesLoading: false,
          programmesLastFetched: Date.now(),
        });
      } catch (error) {
        set({
          programmesError: (error as Error).message,
          programmesLoading: false,
        });
      }
    },

    addProgramme: async (programme) => {
      const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
      try {
        const timestamp = now();
        const pAudit = {
          ...programme,
          createdAt: timestamp,
          createdBy: USER_ID,
          updatedAt: timestamp,
          updatedBy: USER_ID,
        };
        const docRef = await addDoc(collection(db, "programmes"), pAudit);
        set((state) => {
          state.programmes.push({
            ...pAudit,
            id: docRef.id,
          } as ProgrammeTemplate);
        });
      } catch (error) {
        throw error;
      }
    },

    updateProgramme: async (id, updates) => {
      const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
      try {
        const updatePayload = {
          ...updates,
          updatedAt: now(),
          updatedBy: USER_ID,
        };
        await updateDoc(doc(db, "programmes", id), updatePayload);
        set((state) => {
          const index = state.programmes.findIndex((p) => p.id === id);
          if (index !== -1)
            state.programmes[index] = {
              ...state.programmes[index],
              ...updatePayload,
            };
        });
      } catch (error) {
        throw error;
      }
    },

    archiveProgramme: async (id) => {
      const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
      try {
        await updateDoc(doc(db, "programmes", id), {
          isArchived: true,
          updatedAt: now(),
          updatedBy: USER_ID,
        });
        set((state) => {
          const index = state.programmes.findIndex((p) => p.id === id);
          if (index !== -1) state.programmes[index].isArchived = true;
        });
      } catch (error) {
        throw error;
      }
    },

    // ==================== STAFF SLICE ====================
    staff: [],
    staffLoading: false,
    staffError: null,

    fetchStaff: async (force = false) => {
      const { staff, staffLoading } = get();
      if (!force && staff.length > 0) return;
      if (staffLoading) return;

      set({ staffLoading: true, staffError: null });
      try {
        const q = query(
          collection(db, "users"),
          where("role", "in", [
            "admin",
            "facilitator",
            "assessor",
            "moderator",
            "mentor",
            "assistant_facilitator",
            "support_facilitator",
            "assessor",
          ]),
        );
        const snapshot = await getDocs(q);
        const staffList = snapshot.docs.map((doc) => {
          const data = doc.data();
          return {
            id: doc.id,
            fullName: data.fullName || "Unknown Staff",
            email: data.email,
            role: data.role,
            phone: data.phone,
            createdAt: data.createdAt || new Date().toISOString(),
            employerId: data.employerId,
            assessorRegNumber: data.assessorRegNumber,
            status: data.status || "active",
          } as StaffMember;
        });
        set({ staff: staffList, staffLoading: false });
      } catch (error) {
        set({ staffError: (error as Error).message, staffLoading: false });
      }
    },

    addStaff: async (newStaff) => {
      set({ staffLoading: true, staffError: null });
      try {
        const functions = getFunctions();
        const createStaffAccount = httpsCallable(
          functions,
          "createStaffAccount",
        );

        const tempPassword = `mLab${Math.floor(100000 + Math.random() * 900000)}!`;

        const result = await createStaffAccount({
          email: newStaff.email,
          fullName: newStaff.fullName,
          role: newStaff.role,
          phone: newStaff.phone || "N/A",
          employerId: newStaff.employerId || "N/A",
          assessorRegNumber: newStaff.assessorRegNumber || "N/A",
          password: tempPassword,
        });

        const data = result.data as any;

        if (data.success) {
          const createdStaff = {
            ...newStaff,
            id: data.uid || "temp-id-" + Date.now(),
            createdAt: new Date().toISOString(),
            signatureUrl: "",
          } as StaffMember;

          set((state) => {
            state.staff.push(createdStaff);
            state.staffLoading = false;
          });
        }
      } catch (error: any) {
        let errorMessage = "Failed to create account.";
        if (error.code === "functions/permission-denied")
          errorMessage = "You do not have permission to create staff.";
        else if (error.code === "functions/already-exists")
          errorMessage = "A user with this email already exists.";
        else if (error.message) errorMessage = error.message;

        set({ staffLoading: false, staffError: errorMessage });
        throw new Error(errorMessage);
      }
    },

    updateStaff: async (id: string, updates: Partial<StaffMember>) => {
      try {
        const payload = { ...updates, updatedAt: now() };
        await updateDoc(doc(db, "users", id), payload);

        set((state) => {
          const index = state.staff.findIndex((s) => s.id === id);
          if (index !== -1) {
            state.staff[index] = { ...state.staff[index], ...payload };
          }
        });
      } catch (error) {
        console.error("Failed to update staff member", error);
        throw error;
      }
    },

    deleteStaff: async (id) => {
      try {
        const functions = getFunctions();
        const deleteStaffAccount = httpsCallable(
          functions,
          "deleteStaffAccount",
        );

        await deleteStaffAccount({ uid: id });

        set((state) => {
          state.staff = state.staff.filter((s) => s.id !== id);
        });
      } catch (error: any) {
        console.error("Failed to delete staff member:", error);
        throw new Error(error.message || "Failed to delete staff account.");
      }
    },

    updateStaffProfile: async (uid: string, updates: any) => {
      try {
        await updateDoc(doc(db, "users", uid), {
          ...updates,
          updatedAt: now(),
        });
        set((state) => ({
          user: state.user ? { ...state.user, ...updates } : null,
        }));
      } catch (error) {
        throw error;
      }
    },

    importUnifiedLearners: async (file: File) => {
      const USER_ID = getAuth().currentUser?.uid || "System";

      const existingIds = new Set<string>();
      try {
        const learnersSnap = await getDocs(collection(db, "learners"));
        learnersSnap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data.idNumber) {
            existingIds.add(String(data.idNumber).trim());
          }
        });
      } catch (err) {
        console.error("Failed to fetch existing learners for validation", err);
      }

      const validSaqaIds = new Set<string>();
      const validProgNames = new Set<string>();
      try {
        const progSnap = await getDocs(collection(db, "programmes"));
        progSnap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data.saqaId) validSaqaIds.add(String(data.saqaId).trim());
          if (data.name)
            validProgNames.add(String(data.name).toLowerCase().trim());
        });
      } catch (err) {
        console.error("Failed to fetch programmes for validation", err);
      }

      return new Promise((resolve, reject) => {
        Papa.parse(file, {
          header: true,
          skipEmptyLines: true,
          transformHeader: (header) => header.trim(),
          complete: async (results) => {
            const rawData = results.data as any[];
            const errors: string[] = [];
            const learnersMap = new Map<string, any>();

            if (rawData.length === 0) {
              resolve({ success: 0, errors: ["CSV file is empty"] });
              return;
            }

            rawData.forEach((row, index) => {
              try {
                const getVal = (possibleKeys: string[]) => {
                  for (const key of possibleKeys) {
                    const normalizedTarget = key
                      .toLowerCase()
                      .replace(/[\s_*-]/g, "");
                    const exactKey = Object.keys(row).find(
                      (k) =>
                        k.toLowerCase().replace(/[\s_*-]/g, "") ===
                        normalizedTarget,
                    );
                    if (
                      exactKey &&
                      row[exactKey] !== undefined &&
                      row[exactKey] !== null &&
                      String(row[exactKey]).trim() !== ""
                    ) {
                      return String(row[exactKey]).trim();
                    }
                  }
                  return "";
                };

                const idNumber = String(
                  getVal([
                    "nationalid",
                    "idnumber",
                    "learneralternateid",
                    "identitynumber",
                    "id",
                  ]),
                ).trim();
                const firstName = getVal([
                  "learnerfirstname",
                  "firstname",
                  "name",
                  "first",
                ]);
                const lastName = getVal([
                  "learnerlastname",
                  "lastname",
                  "surname",
                  "last",
                ]);
                let fullName = getVal(["fullname", "learnerfullname"]);
                if (!fullName && (firstName || lastName))
                  fullName = `${firstName} ${lastName}`.trim();

                const saqaId = String(
                  getVal(["qualificationid", "saqaid"]),
                ).trim();
                const progName = getVal([
                  "programmename",
                  "qualificationname",
                  "qualificationtitle",
                ]);

                if (idNumber && existingIds.has(idNumber)) {
                  errors.push(
                    `Row ${index + 2}: Skipped (Learner with ID ${idNumber} already exists in the system)`,
                  );
                  return;
                }

                const isSaqaMatch = saqaId !== "" && validSaqaIds.has(saqaId);
                const isNameMatch =
                  progName !== "" &&
                  validProgNames.has(progName.toLowerCase().trim());

                if (!isSaqaMatch && !isNameMatch) {
                  errors.push(
                    `Row ${index + 2}: Skipped (Qualification "${progName || saqaId}" not found in system)`,
                  );
                  return;
                }

                if (!idNumber || !fullName) {
                  errors.push(
                    `Row ${index + 2}: Skipped (Missing critical data: ID or Full Name)`,
                  );
                  return;
                }

                const issueDateStr =
                  getVal(["statementofresultsissuedate", "issuedate"]) ||
                  now().split("T")[0];
                const providerCode =
                  getVal(["sdpcode", "providercode"]) ||
                  import.meta.env.VITE_SDP_CODE ||
                  "SDP070824115131";

                if (!learnersMap.has(idNumber)) {
                  learnersMap.set(idNumber, {
                    id: idNumber,
                    fullName,
                    idNumber,
                    firstName: firstName || fullName.split(" ")[0],
                    lastName:
                      lastName || fullName.split(" ").slice(1).join(" "),
                    email: getVal([
                      "learneremailaddress",
                      "emailaddress",
                      "email",
                    ]),
                    phone: getVal([
                      "learnercellphonenumber",
                      "cellphonenumber",
                      "phone",
                      "mobile",
                    ]),
                    dateOfBirth: getVal([
                      "learnerbirthdate",
                      "dateofbirth",
                      "dob",
                    ]),
                    isArchived: false,
                    isDraft: true,
                    qualification: {
                      name: progName,
                      saqaId: saqaId,
                      credits:
                        parseInt(getVal(["totalcredits", "credits"])) || 0,
                      nqfLevel: parseInt(getVal(["nqflevel", "level"])) || 0,
                      dateAssessed: "",
                    },
                    verificationCode:
                      getVal(["verificationcode"]) ||
                      generateSorId(fullName, issueDateStr, providerCode),
                    issueDate: issueDateStr,
                    cohortId: "",
                    status: "active",
                    createdAt: now(),
                    createdBy: USER_ID,
                  });
                }
              } catch (err: any) {
                errors.push(`Row ${index + 2} Error: ${err.message}`);
              }
            });

            try {
              const batch = writeBatch(db);
              let batchCount = 0;

              learnersMap.forEach((learner) => {
                const docRef = doc(db, "staging_learners", learner.idNumber);
                batch.set(docRef, sanitizeForFirestore(learner), {
                  merge: true,
                });
                batchCount++;
              });

              if (batchCount > 0) {
                await batch.commit();
                await get().fetchStagingLearners();
              }

              resolve({ success: batchCount, errors });
            } catch (systemError) {
              console.error("Batch Commit Failed:", systemError);
              reject(systemError);
            }
          },
          error: (error) => reject(error),
        });
      });
    },

    importProgrammesFromCSV: async (file: File) => {
      return { success: 0, errors: [] } as any;
    },

    dropLearner: async (id, reason) => {
      try {
        const existingRow = get().learners.find((l) => l.id === id);
        if (!existingRow) return;

        const timestamp = now();
        const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
        const enrolSnap = await getDoc(enrolRef);

        if (enrolSnap.exists()) {
          await updateDoc(enrolRef, {
            status: "dropped",
            exitReason: reason,
            exitDate: timestamp,
            updatedAt: timestamp,
          });
        } else {
          await updateDoc(doc(db, "learners", existingRow.learnerId), {
            status: "dropped",
            exitReason: reason,
            exitDate: timestamp,
            updatedAt: timestamp,
          });
        }

        set((state) => {
          const index = state.learners.findIndex((l) => l.id === id);
          if (index !== -1) {
            state.learners[index].status = "dropped";
            state.learners[index].exitReason = reason;
            state.learners[index].exitDate = timestamp;
          }
        });
      } catch (error) {
        console.error("Failed to drop learner", error);
        throw error;
      }
    },

    updateLearnerPlacement: async (enrollmentId, employerId, mentorId) => {
      try {
        const existingLearner = get().learners.find(
          (l) => l.enrollmentId === enrollmentId || l.id === enrollmentId,
        );

        if (!existingLearner) {
          throw new Error(
            "Cannot place learner: Enrollment record not found in local state.",
          );
        }

        const actualLearnerId = existingLearner.learnerId || existingLearner.id;
        const actualEnrollmentId =
          existingLearner.enrollmentId || existingLearner.id;

        const payload = {
          employerId,
          mentorId,
          placementDate: now(),
          updatedAt: now(),
        };

        const batch = writeBatch(db);

        batch.set(doc(db, "enrollments", actualEnrollmentId), payload, {
          merge: true,
        });
        batch.set(doc(db, "learners", actualLearnerId), payload, {
          merge: true,
        });

        const q = query(
          collection(db, "learner_submissions"),
          where("learnerId", "==", actualLearnerId),
          where("moduleType", "in", ["workplace", "qcto_workplace"]),
        );
        const submissionSnap = await getDocs(q);

        if (!submissionSnap.empty) {
          submissionSnap.forEach((docSnap) => {
            batch.update(docSnap.ref, {
              employerId: employerId,
              mentorId: mentorId,
              updatedAt: now(),
            });
          });
        }

        await batch.commit();

        await get().fetchLearners(true);
        if (get().fetchSubmissions) await get().fetchSubmissions();
      } catch (error: any) {
        console.error("Failed to update placement in Firebase:", error);
        throw error;
      }
    },

    leaveRequests: [],
    isFetchingLeaves: false,

    fetchFacilitatorLeaveRequests: async (facilitatorId: string) => {
      set({ isFetchingLeaves: true });
      try {
        const cohortQuery = query(
          collection(db, "cohorts"),
          where("facilitatorId", "==", facilitatorId),
        );
        const cohortSnapshot = await getDocs(cohortQuery);
        const cohortIds = cohortSnapshot.docs.map((doc) => doc.id);

        if (cohortIds.length === 0) {
          set({ leaveRequests: [], isFetchingLeaves: false });
          return;
        }

        let requests: any[] = [];
        const chunks = [];
        for (let i = 0; i < cohortIds.length; i += 30) {
          chunks.push(cohortIds.slice(i, i + 30));
        }

        for (const chunk of chunks) {
          const q = query(
            collection(db, "leave_requests"),
            where("cohortId", "in", chunk),
          );
          const snapshot = await getDocs(q);
          snapshot.docs.forEach((doc) => {
            requests.push({ id: doc.id, ...(doc.data() as any) });
          });
        }

        const uniqueLearnerIds = [
          ...new Set(requests.map((r) => r.learnerId).filter(Boolean)),
        ];

        if (uniqueLearnerIds.length > 0) {
          const learnerPromises = uniqueLearnerIds.map((id) =>
            getDoc(doc(db, "learners", String(id))),
          );
          const learnerDocs = await Promise.all(learnerPromises);

          const learnerMap: Record<string, string> = {};
          learnerDocs.forEach((docSnap) => {
            if (docSnap.exists()) {
              const data = docSnap.data();
              learnerMap[docSnap.id] =
                data.fullName ||
                `${data.firstName || ""} ${data.lastName || ""}`.trim() ||
                "Unknown Learner";
            }
          });

          requests = requests.map((req) => ({
            ...req,
            learnerName:
              learnerMap[req.learnerId] || req.learnerName || req.learnerId,
          }));
        }

        requests.sort((a: any, b: any) => {
          const timeA = a.submittedOn?.toMillis
            ? a.submittedOn.toMillis()
            : new Date(a.submittedOn || 0).getTime();
          const timeB = b.submittedOn?.toMillis
            ? b.submittedOn.toMillis()
            : new Date(b.submittedOn || 0).getTime();
          return timeB - timeA;
        });

        set({ leaveRequests: requests, isFetchingLeaves: false });
      } catch (error) {
        console.error("Error fetching leave requests:", error);
        set({ isFetchingLeaves: false, leaveRequests: [] });
      }
    },
    updateLeaveStatus: async (
      requestId: string,
      status: "Approved" | "Declined",
      reviewerData?: { reviewedBy: string; reviewedByName: string },
    ) => {
      try {
        const docRef = doc(db, "leave_requests", requestId);

        const updatePayload: any = {
          status,
          updatedAt: new Date(),
        };

        if (reviewerData) {
          updatePayload.reviewedBy = reviewerData.reviewedBy;
          updatePayload.reviewedByName = reviewerData.reviewedByName;
          updatePayload.reviewedAt = new Date();
        }

        await updateDoc(docRef, updatePayload);

        set((state) => ({
          leaveRequests: state.leaveRequests.map((req) =>
            req.id === requestId ? { ...req, ...updatePayload } : req,
          ),
        }));
      } catch (error) {
        console.error("Error updating leave request:", error);
        throw error;
      }
    },
  })),
);

// // src/store/useStore.ts

// import { create } from "zustand";
// import { immer } from "zustand/middleware/immer";
// import { db } from "../lib/firebase";
// import { getFunctions, httpsCallable } from "firebase/functions";
// import {
//   collection,
//   doc,
//   getDocs,
//   addDoc,
//   updateDoc,
//   deleteDoc,
//   query,
//   orderBy,
//   where,
//   writeBatch,
//   getDoc,
//   setDoc,
//   arrayUnion,
//   arrayRemove,
// } from "firebase/firestore";
// import Papa from "papaparse";
// import type {
//   DashboardLearner,
//   ProgrammeTemplate,
//   Employer,
//   SystemSettings,
// } from "../types";
// import type { UserProfile } from "../types/auth.types";
// import { getAuth } from "firebase/auth";
// import {
//   createCohortSlice,
//   type CohortSlice,
// } from "./slices/cohortSlice.ts/cohortSlice";
// import { generateSorId } from "../pages/utils/validation";
// import type { EcosystemSliceState } from "../types/ecosystem.types";
// import { createEcosystemSlice } from "./slices/ecosystemSlice";
// import {
//   createPlacementSlice,
//   type PlacementSliceState,
// } from "./slices/placementSlice";
// import {
//   createAssessmentsSlice,
//   type AssessmentsSlice,
// } from "./slices/assessmentsSlice";

// const now = () => new Date().toISOString();

// export interface EnrollmentRecord {
//   cohortId: string;
//   programmeId: string;
//   status: "active" | "dropped" | "completed";
//   dateAssigned: string;
//   exitDate?: string | null;
//   exitReason?: string;
// }

// // export interface StaffMember {
// //   id: string;
// //   fullName: string;
// //   email: string;
// //   role:
// //     | "admin"
// //     | "facilitator"
// //     | "assessor"
// //     | "moderator"
// //     | "mentor"
// //     | "assistant_facilitator"
// //     | "support_facilitator";
// //   phone?: string;
// //   authUid: string;
// //   assessorRegNumber?: string;
// //   employerId?: string;
// //   status?: "active" | "archived";
// //   createdAt?: string;
// //   updatedAt?: string;
// // }
// // Define the roles once
// export type StaffRole =
//   | "admin"
//   | "facilitator"
//   | "assessor"
//   | "moderator"
//   | "mentor"
//   | "assistant_facilitator"
//   | "support_facilitator";

// export interface StaffMember {
//   id: string;
//   fullName: string;
//   email: string;
//   role: StaffRole;
//   secondaryRoles?: StaffRole[];
//   phone?: string;
//   authUid: string;
//   assessorRegNumber?: string;
//   employerId?: string;
//   status?: "active" | "archived";
//   createdAt?: string;
//   updatedAt?: string;
// }

// export interface AttendanceRecord {
//   id?: string;
//   cohortId: string;
//   date: string;
//   facilitatorId: string;
//   presentLearners: string[];
//   notes?: string;
// }

// // const PROFILE_KEYS = [
// //   "fullName",
// //   "firstName",
// //   "lastName",
// //   "idNumber",
// //   "dateOfBirth",
// //   "email",
// //   "phone",
// //   "mobile",
// //   "profilePhotoUrl",
// //   "profileCompleted",
// //   "authUid",
// //   "uid",
// //   "authStatus",
// //   "demographics",
// // ];

// const PROFILE_KEYS = [
//   "fullName",
//   "firstName",
//   "lastName",
//   "idNumber",
//   "dateOfBirth",
//   "email",
//   "phone",
//   "mobile",
//   "profilePhotoUrl",
//   "profileCompleted",
//   "authUid",
//   "uid",
//   "authStatus",
//   "demographics",
//   "cohortId",
//   "campusId",
//   "qualification",
//   "uploadedDocuments",
//   "documentHistory",
//   "complianceDocs",
//   "nextOfKin",
//   "sameAsResidential",
// ];

// // Helper to scrub undefined values before Firestore writes
// const sanitizeForFirestore = (obj: any): any => {
//   if (obj === undefined) return "";
//   if (obj === null) return null;
//   if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
//   if (typeof obj === "object") {
//     const cleaned: any = {};
//     for (const key in obj) {
//       cleaned[key] =
//         obj[key] === undefined ? "" : sanitizeForFirestore(obj[key]);
//     }
//     return cleaned;
//   }
//   return obj;
// };

// // STUDENT ID GENERATOR
// export const generateStudentId = (cohortId: string, enrollmentId: string) => {
//   const dynamicPrefix =
//     cohortId && cohortId.length > 2
//       ? cohortId
//           .replace(/[^a-zA-Z0-9]/g, "")
//           .slice(0, 4)
//           .toUpperCase()
//       : "CODE";
//   return `${dynamicPrefix}-CT-${enrollmentId.slice(-6).toUpperCase()}`;
// };

// interface StoreState
//   extends
//     CohortSlice,
//     EcosystemSliceState,
//     PlacementSliceState,
//     AssessmentsSlice {
//   user: UserProfile | null;
//   loading: boolean;
//   setUser: (user: UserProfile | null) => void;
//   setLoading: (loading: boolean) => void;
//   refreshUser: () => Promise<void>;

//   // --- LEARNERS SLICE ---
//   learners: DashboardLearner[];
//   stagingLearners: DashboardLearner[];
//   learnersLoading: boolean;
//   learnersError: string | null;
//   learnersLastFetched: number | null;

//   clearUser: () => void;

//   fetchLearners: (force?: boolean) => Promise<void>;
//   fetchStagingLearners: () => Promise<void>;

//   // approveStagingLearners: (learners: DashboardLearner[]) => Promise<void>;
//   approveStagingLearners: (
//     learners: DashboardLearner[],
//     mode?: "standard" | "shadow" | "offline",
//   ) => Promise<void>;

//   inviteLearner: (learner: DashboardLearner) => Promise<void>;
//   discardStagingLearners: (ids: string[]) => Promise<void>;

//   settings: SystemSettings | null;
//   fetchSettings: () => Promise<void>;

//   updateSettings: (updates: Partial<SystemSettings>) => Promise<void>;

//   addLearner: (
//     learner: Omit<
//       DashboardLearner,
//       | "id"
//       | "learnerId"
//       | "enrollmentId"
//       | "createdAt"
//       | "createdBy"
//       | "updatedAt"
//       | "updatedBy"
//     >,
//   ) => Promise<void>;
//   updateLearner: (
//     id: string,
//     updates: Partial<DashboardLearner>,
//   ) => Promise<void>;
//   archiveLearner: (id: string) => Promise<void>;
//   deleteLearnerPermanent: (
//     id: string,
//     audit: { reason: string; adminId: string; adminName: string },
//   ) => Promise<void>;
//   restoreLearner: (id: string) => Promise<void>;
//   dropLearner: (id: string, reason: string) => Promise<void>;
//   archiveCohort: (year: string) => Promise<{ count: number }>;

//   // RELATIONAL ACTIONS
//   enrollLearnerInCohort: (
//     learnerId: string,
//     cohortId: string,
//     programmeId: string,
//   ) => Promise<void>;
//   dropLearnerFromCohort: (
//     learnerId: string,
//     cohortId: string,
//     reason: string,
//   ) => Promise<void>;

//   // --- PROGRAMMES SLICE ---
//   programmes: ProgrammeTemplate[];
//   programmesLoading: boolean;
//   programmesError: string | null;
//   programmesLastFetched: number | null;
//   fetchProgrammes: (force?: boolean) => Promise<void>;
//   addProgramme: (
//     programme: Omit<
//       ProgrammeTemplate,
//       "id" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy"
//     >,
//   ) => Promise<void>;
//   updateProgramme: (
//     id: string,
//     updates: Partial<ProgrammeTemplate>,
//   ) => Promise<void>;
//   archiveProgramme: (id: string) => Promise<void>;

//   // --- STAFF SLICE ---
//   staff: StaffMember[];
//   staffLoading: boolean;
//   staffError: string | null;
//   fetchStaff: (force?: boolean) => Promise<void>;
//   addStaff: (staff: Omit<StaffMember, "id" | "createdAt">) => Promise<void>;
//   updateStaff: (id: string, updates: Partial<StaffMember>) => Promise<void>;
//   deleteStaff: (id: string) => Promise<void>;
//   updateStaffProfile: (uid: string, updates: any) => Promise<void>;

//   // --- BULK IMPORT ACTIONS ---
//   importUnifiedLearners: (
//     file: File,
//   ) => Promise<{ success: number; errors: string[] }>;
//   importProgrammesFromCSV: (
//     file: File,
//   ) => Promise<{ success: number; errors: string[] }>;

//   assignAssessmentToLearner: (
//     assessmentTemplate: any,
//     learner: DashboardLearner,
//   ) => Promise<string>;

//   employers: Employer[];
//   fetchEmployers: () => Promise<void>;

//   updateLearnerPlacement: (
//     enrollmentId: string,
//     employerId: string,
//     mentorId: string,
//   ) => Promise<void>;

//   // --- WORKPLACE MENTOR DATA ---
//   assessments: any[];
//   submissions: any[];
//   enrollments: any[];
//   fetchAssessments: () => Promise<void>;
//   fetchSubmissions: () => Promise<void>;
//   fetchEnrollments: () => Promise<void>;

//   // AD-HOC CERTIFICATE STUDIO HISTORY
//   adHocCertificates: any[];
//   fetchAdHocCertificates: (force?: boolean) => Promise<void>;

//   certificateGroups: any[];
//   fetchCertificateGroups: (force?: boolean) => Promise<void>;
//   createCertificateGroup: (name: string) => Promise<void>;

//   renameCertificateGroup: (id: string, newName: string) => Promise<void>;

//   leaveRequests: any[];
//   isFetchingLeaves: boolean;
//   fetchFacilitatorLeaveRequests: (facilitatorId: string) => Promise<void>;
//   // updateLeaveStatus: (
//   //   requestId: string,
//   //   status: "Approved" | "Declined",
//   // ) => Promise<void>;
//   updateLeaveStatus: (
//     requestId: string,
//     status: "Approved" | "Declined",
//     reviewerData?: { reviewedBy: string; reviewedByName: string },
//   ) => Promise<void>;
// }

// export const useStore = create<StoreState>()(
//   immer((set, get, api) => ({
//     ...createCohortSlice(set, get, api),

//     ...createEcosystemSlice(set as any, get, api as any),

//     ...createPlacementSlice(set as any, get, api as any),

//     ...createAssessmentsSlice(set as any, get, api as any),

//     user: null,
//     loading: true,
//     setUser: (user) => set({ user }),
//     setLoading: (loading) => set({ loading }),

//     clearUser: () => set({ user: null }),

//     refreshUser: async () => {
//       const currentUser = get().user;
//       if (!currentUser?.uid) return;
//       try {
//         const userDoc = await getDoc(doc(db, "users", currentUser.uid));
//         if (userDoc.exists()) {
//           const data = userDoc.data();
//           const updatedProfile: UserProfile = {
//             ...currentUser,
//             fullName: data.fullName || currentUser.fullName,
//             role: data.role || currentUser.role,
//             profileCompleted: data.profileCompleted === true,
//           };
//           set({ user: updatedProfile });
//         }
//       } catch (error) {
//         console.error("Store: Failed to refresh user data", error);
//       }
//     },

//     // AD-HOC CERTIFICATE STUDIO HISTORY FETCH
//     adHocCertificates: [],
//     fetchAdHocCertificates: async (force = false) => {
//       const { adHocCertificates } = get();
//       if (!force && adHocCertificates.length > 0) return;

//       try {
//         const q = query(
//           collection(db, "ad_hoc_certificates"),
//           orderBy("createdAt", "desc"),
//         );
//         const snap = await getDocs(q);
//         const history = snap.docs.map((doc) => ({
//           id: doc.id,
//           ...doc.data(),
//         }));
//         set({ adHocCertificates: history });
//       } catch (error) {
//         console.error("Failed to load ad-hoc certificates:", error);
//       }
//     },
//     certificateGroups: [],
//     fetchCertificateGroups: async (force = false) => {
//       const { certificateGroups } = get();
//       if (!force && certificateGroups.length > 0) return;

//       try {
//         const q = query(
//           collection(db, "certificate_groups"),
//           orderBy("createdAt", "desc"),
//         );
//         const snap = await getDocs(q);
//         set({
//           certificateGroups: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
//         });
//       } catch (error) {
//         console.error("Group Fetch Error:", error);
//       }
//     },
//     createCertificateGroup: async (name: string) => {
//       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//       try {
//         await addDoc(collection(db, "certificate_groups"), {
//           name,
//           createdBy: USER_ID,
//           createdAt: new Date().toISOString(),
//         });
//         await get().fetchCertificateGroups(true);
//       } catch (error) {
//         console.error("Failed to create folder", error);
//         throw error;
//       }
//     },
//     renameCertificateGroup: async (id: string, newName: string) => {
//       try {
//         await updateDoc(doc(db, "certificate_groups", id), {
//           name: newName,
//           updatedAt: new Date().toISOString(),
//         });
//         await get().fetchCertificateGroups(true);
//       } catch (error) {
//         console.error("Failed to rename folder", error);
//         throw error;
//       }
//     },

//     // --- MENTOR DATA FETCHERS ---
//     assessments: [],
//     submissions: [],
//     enrollments: [],

//     // fetchAssessments: async () => {
//     //   try {
//     //     const snap = await getDocs(collection(db, "assessments"));
//     //     set({ assessments: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
//     //   } catch (e) {
//     //     console.error(e);
//     //   }
//     // },
//     fetchAssessments: async (forceRefresh = false) => {
//       const state = get() as any;
//       if (!forceRefresh && state.assessments.length > 0) return;

//       set({ isFetchingAssessments: true });
//       try {
//         const user = state.user;
//         let q;

//         // Admins see everything. Everyone else sees only what they created or collaborate on.
//         if (user?.role === "admin" || user?.isSuperAdmin) {
//           q = query(collection(db, "assessments"));
//         } else {
//           // Note: Firestore doesn't natively support complex OR queries easily without composite indexes.
//           // For absolute safety and to prevent index errors, we fetch all and filter in memory for non-admins.
//           // If you have thousands of assessments, you should create a Firebase Cloud Function instead.
//           q = query(collection(db, "assessments"));
//         }

//         const snap = await getDocs(q);
//         let results = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

//         // Memory Filter for Facilitators/Assessors
//         if (user?.role !== "admin" && !user?.isSuperAdmin) {
//           results = results.filter(
//             (a: any) =>
//               a.createdBy === user?.uid ||
//               a.facilitatorId === user?.uid ||
//               (a.collaboratorIds && a.collaboratorIds.includes(user?.uid)),
//           );
//         }

//         set({ assessments: results, isFetchingAssessments: false });
//       } catch (e) {
//         console.error("Error fetching assessments:", e);
//         set({ isFetchingAssessments: false });
//       }
//     },

//     fetchSubmissions: async () => {
//       try {
//         const snap = await getDocs(collection(db, "learner_submissions"));
//         set({ submissions: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
//       } catch (e) {
//         console.error(e);
//       }
//     },

//     fetchEnrollments: async () => {
//       try {
//         const snap = await getDocs(collection(db, "enrollments"));
//         set({ enrollments: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
//       } catch (e) {
//         console.error(e);
//       }
//     },

//     // ==================== EMPLOYERS SLICE ====================
//     employers: [],
//     fetchEmployers: async () => {
//       try {
//         const querySnapshot = await getDocs(collection(db, "employers"));
//         const employersData = querySnapshot.docs.map((doc) => ({
//           id: doc.id,
//           ...doc.data(),
//         })) as Employer[];

//         employersData.sort((a, b) => a.name.localeCompare(b.name));
//         set({ employers: employersData });
//       } catch (error) {
//         console.error("Error fetching employers:", error);
//       }
//     },

//     // ==================== LEARNERS SLICE ====================
//     learners: [],
//     learnersLoading: false,
//     learnersError: null,
//     learnersLastFetched: null,

//     fetchLearners: async (force = false) => {
//       const { learnersLastFetched, learnersLoading } = get();

//       // CACHE SHIELD
//       // Prevent redundant network calls if data was fetched less than 5 minutes ago
//       if (
//         !force &&
//         learnersLastFetched &&
//         Date.now() - learnersLastFetched < 5 * 60 * 1000
//       )
//         return;

//       if (learnersLoading) return;

//       set({ learnersLoading: true, learnersError: null });

//       try {
//         // PARALLEL FETCH
//         // Get the entire Identity database and the entire Registration Ledger simultaneously
//         const [profilesSnap, enrollmentsSnap] = await Promise.all([
//           getDocs(query(collection(db, "learners"))),
//           getDocs(query(collection(db, "enrollments"))),
//         ]);

//         const profilesMap = new Map<string, any>();
//         const combinedLearners: DashboardLearner[] = [];
//         const usedProfileIds = new Set<string>();

//         //  MAP IDENTITIES
//         // Every document ID in the 'learners' collection is strictly an idNumber
//         profilesSnap.docs.forEach((doc) => {
//           profilesMap.set(doc.id, { id: doc.id, ...doc.data() });
//         });

//         // PROCESS THE REGISTRATION LEDGER
//         // Match every enrollment document to its physical human profile
//         enrollmentsSnap.docs.forEach((docSnap) => {
//           const enrollment = docSnap.data();
//           const profile = profilesMap.get(enrollment.learnerId);

//           // GHOST SHIELD: We only process the join if the Human Profile exists and is valid
//           if (profile && (profile.fullName || profile.idNumber)) {
//             usedProfileIds.add(profile.id);

//             combinedLearners.push({
//               ...profile, // Physical Identity
//               ...enrollment, // Relational Ledger Data
//               id: docSnap.id, // Use the unique Ledger ID (cohortId_idNumber)
//               enrollmentId: docSnap.id,
//               learnerId: profile.id,
//             } as DashboardLearner);
//           } else if (!profile) {
//             // // Log orphan records for system cleanup but do not show in UI
//             // console.warn(
//             //   ` Orphaned Enrollment found: ${docSnap.id} points to missing idNumber ${enrollment.learnerId}`,
//             // );
//           }
//         });

//         // INJECT DORMANT PROFILES
//         // Find Humans who exist in the 'learners' collection but are not currently enrolled in any class
//         profilesMap.forEach((profile, profileId) => {
//           if (!usedProfileIds.has(profileId)) {
//             // Check for minimum data integrity before adding to the directory
//             if (profile.fullName || profile.idNumber) {
//               combinedLearners.push({
//                 ...profile,
//                 id: profileId, // Deterministic ID (idNumber)
//                 enrollmentId: "", // Explicitly empty: No active ledger record
//                 learnerId: profileId,
//                 cohortId: profile.cohortId || "", // Pointer to last known cohort or empty
//               } as DashboardLearner);
//             }
//           }
//         });

//         //  DETERMINISTIC SORT
//         // Ensure the directory is always alphabetical for the UI
//         combinedLearners.sort((a, b) => {
//           const nameA = String(a.fullName || "").toLowerCase();
//           const nameB = String(b.fullName || "").toLowerCase();
//           return nameA.localeCompare(nameB);
//         });

//         // 7. 💾 UPDATE GLOBAL STATE
//         set({
//           learners: combinedLearners,
//           learnersLoading: false,
//           learnersLastFetched: Date.now(),
//         });
//       } catch (systemError: any) {
//         // SYSTEM ERROR PROPAGATION
//         console.error("Critical Fetch Failure in fetchLearners:", systemError);
//         set({
//           learnersError:
//             systemError.message || "Failed to synchronize learner directory.",
//           learnersLoading: false,
//         });
//         throw systemError;
//       }
//     },

//     addLearner: async (payload) => {
//       const USER_ID = getAuth().currentUser?.uid || "System";

//       // STRICT VALIDATION: No Fallbacks
//       // We enforce the idNumber as the physical Document ID to prevent ghost duplicates.
//       if (!payload.idNumber || payload.idNumber.trim() === "") {
//         throw new Error(
//           "Validation Error: Learner ID Number is strictly required to initialize a profile.",
//         );
//       }

//       const learnerDocId = payload.idNumber.trim();

//       try {
//         const timestamp = now();
//         const profileData: any = {};

//         // DATA SEPARATION
//         // Extract only keys belonging to the physical Identity Profile
//         Object.keys(payload).forEach((key) => {
//           if (PROFILE_KEYS.includes(key)) {
//             profileData[key] = (payload as any)[key];
//           }
//         });

//         // IDENTITY CONSTRUCTION
//         // Anchor the identity with deterministic metadata
//         profileData.id = learnerDocId;
//         profileData.learnerId = learnerDocId;
//         profileData.createdAt = timestamp;
//         profileData.createdBy = USER_ID;
//         profileData.updatedAt = timestamp;
//         profileData.updatedBy = USER_ID;
//         profileData.authStatus = "pending";
//         profileData.isArchived = false;
//         profileData.isDraft = false;

//         // Ensure cohortId is strictly a real string or empty (Dormant state)
//         // We do NOT use "Unassigned" as a fallback string.
//         profileData.cohortId = payload.cohortId || "";

//         // PHYSICAL WRITE: Identity Profile
//         // Using setDoc with the ID Number ensures we anchor to the Human Identity.
//         // This prevents the creation of auto-generated "ghost" IDs.
//         await setDoc(
//           doc(db, "learners", learnerDocId),
//           sanitizeForFirestore(profileData),
//           { merge: true },
//         );

//         // RELATIONSHIP SYNC: The Registration Ledger
//         // We only create an enrollment record if a valid cohortId is provided.
//         // This implements the "Importing is not Enrolling" product rule.
//         if (payload.cohortId && payload.cohortId !== "") {
//           const batch = writeBatch(db);
//           const enrollmentId = `${payload.cohortId}_${learnerDocId}`;

//           // GENERATE OFFICIAL STUDENT ID
//           const studentId = generateStudentId(payload.cohortId, enrollmentId);

//           const enrollmentData = {
//             id: enrollmentId,
//             learnerId: learnerDocId,
//             cohortId: payload.cohortId,
//             qualification: payload.qualification || {},
//             status: "active",
//             verificationCode: (payload as any).verificationCode || studentId,
//             enrolledAt: timestamp,
//             updatedAt: timestamp,
//             assignedBy: USER_ID,
//             isArchived: false,
//             practicalModules: (payload as any).practicalModules || [],
//             knowledgeModules: (payload as any).knowledgeModules || [],
//             workExperienceModules: (payload as any).workExperienceModules || [],
//           };

//           // Create the Ledger Entry
//           batch.set(
//             doc(db, "enrollments", enrollmentId),
//             sanitizeForFirestore(enrollmentData),
//             { merge: true },
//           );

//           // Update the Cohort Register
//           batch.update(doc(db, "cohorts", payload.cohortId), {
//             learnerIds: arrayUnion(learnerDocId),
//           });

//           // Ghost Cleanup
//           batch.delete(doc(db, "enrollments", `Unassigned_${learnerDocId}`));

//           await batch.commit();
//         }

//         //  UI STATE REFRESH
//         // Fetch fresh data from the server to ensure local state matches deterministic IDs.
//         await get().fetchLearners(true);
//         if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();

//         console.log(`System: Successfully initialized profile ${learnerDocId}`);
//       } catch (systemError: any) {
//         // Log the raw system error and propagate it to the UI
//         console.error(" Critical Failure in addLearner:", systemError);
//         throw systemError;
//       }
//     },
//     // addLearner: async (payload) => {
//     //   const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//     //   try {
//     //     const timestamp = now();
//     //     const profileData: any = {};
//     //     const enrollmentData: any = {};

//     //     Object.keys(payload).forEach((key) => {
//     //       if (PROFILE_KEYS.includes(key))
//     //         profileData[key] = (payload as any)[key];
//     //       else enrollmentData[key] = (payload as any)[key];
//     //     });

//     //     profileData.createdAt = timestamp;
//     //     profileData.createdBy = USER_ID;
//     //     // Add cohort pointer for fast UI loading
//     //     profileData.cohortId = enrollmentData.cohortId || "Unassigned";

//     //     enrollmentData.createdAt = timestamp;
//     //     enrollmentData.createdBy = USER_ID;
//     //     enrollmentData.isDraft = false;
//     //     enrollmentData.isArchived = false;
//     //     enrollmentData.status = "in-progress";

//     //     if (!enrollmentData.verificationCode) {
//     //       const issueDate = enrollmentData.issueDate || timestamp.split("T")[0];
//     //       const name = profileData.fullName || "Unknown Learner";
//     //       const providerCode =
//     //         import.meta.env.VITE_SDP_CODE || "SDP070824115131";

//     //       enrollmentData.verificationCode = generateSorId(
//     //         name,
//     //         issueDate,
//     //         providerCode,
//     //       );
//     //       enrollmentData.issueDate = issueDate;
//     //     }

//     //     let finalLearnerId = "";

//     //     const q = query(
//     //       collection(db, "learners"),
//     //       where("idNumber", "==", profileData.idNumber),
//     //     );
//     //     const existingSnap = await getDocs(q);

//     //     if (!existingSnap.empty) {
//     //       finalLearnerId = existingSnap.docs[0].id;
//     //       await updateDoc(doc(db, "learners", finalLearnerId), {
//     //         ...profileData,
//     //         updatedAt: timestamp,
//     //       });
//     //     } else {
//     //       const newProfileRef = await addDoc(
//     //         collection(db, "learners"),
//     //         profileData,
//     //       );
//     //       finalLearnerId = newProfileRef.id;
//     //     }

//     //     enrollmentData.learnerId = finalLearnerId;

//     //     // FIX: Use Registration Ledger Pattern for manually added learners too!
//     //     const enrollmentId = `${enrollmentData.cohortId || "Unassigned"}_${finalLearnerId}`;
//     //     enrollmentData.id = enrollmentId;

//     //     const newEnrollmentRef = doc(db, "enrollments", enrollmentId);
//     //     await setDoc(newEnrollmentRef, enrollmentData, { merge: true });

//     //     set((state) => {
//     //       state.learners.push({
//     //         ...profileData,
//     //         ...enrollmentData,
//     //         id: enrollmentId,
//     //         enrollmentId: enrollmentId,
//     //         learnerId: finalLearnerId,
//     //       } as DashboardLearner);
//     //     });
//     //   } catch (error) {
//     //     console.error("Failed to add learner", error);
//     //     throw error;
//     //   }
//     // },

//     updateLearner: async (id, updates) => {
//       const CURRENT_USER_ID = getAuth().currentUser?.uid || "System";
//       const timestamp = now();

//       try {
//         const state = get();

//         // 🚀 FIX 1: Robust ID Matching
//         let existingRow = state.learners.find(
//           (l) =>
//             l.id === id ||
//             l.learnerId === id ||
//             l.idNumber === id ||
//             l.authUid === id,
//         );

//         // 🚀 FIX 2: Database Fallback (For Learner Portal)
//         if (!existingRow) {
//           const docSnap = await getDoc(doc(db, "learners", id));
//           if (docSnap.exists()) {
//             existingRow = { id: docSnap.id, ...docSnap.data() } as any;
//           }
//         }

//         // STRICT VALIDATION
//         if (!existingRow) {
//           throw new ReferenceError(
//             `Update Failed: Learner record with ID ${id} not found in database or local state.`,
//           );
//         }

//         // DETERMINISTIC ANCHOR
//         const learnerIdNumber = existingRow.idNumber || existingRow.id;
//         const oldCohortId = existingRow.cohortId || "";
//         const newCohortId = updates.cohortId;

//         const batch = writeBatch(db);

//         // PREPARE PROFILE UPDATES (Identity)
//         const profileUpdates: any = {
//           updatedAt: timestamp,
//           updatedBy: CURRENT_USER_ID,
//         };

//         // Map updates to profile keys
//         Object.keys(updates).forEach((key) => {
//           if (PROFILE_KEYS.includes(key)) {
//             profileUpdates[key] = (updates as any)[key];
//           }
//         });

//         // Physical write to 'learners' collection
//         batch.set(
//           doc(db, "learners", learnerIdNumber),
//           sanitizeForFirestore(profileUpdates),
//           { merge: true },
//         );

//         // HANDLE RELATIONAL SYNC (The Ledger Logic)
//         const isCohortChanging =
//           newCohortId !== undefined && newCohortId !== oldCohortId;

//         if (isCohortChanging) {
//           // A. TRANSFER TO NEW CLASS (Create New Ledger)
//           if (newCohortId && newCohortId !== "") {
//             const newEnrollmentId = `${newCohortId}_${learnerIdNumber}`;
//             const studentId = generateStudentId(newCohortId, newEnrollmentId);

//             const newEnrollmentData = {
//               ...existingRow,
//               ...updates,
//               id: newEnrollmentId,
//               learnerId: learnerIdNumber,
//               cohortId: newCohortId,
//               verificationCode:
//                 (updates as any).verificationCode ||
//                 existingRow.verificationCode ||
//                 studentId,
//               status: "active",
//               enrolledAt: existingRow.createdAt || timestamp,
//               updatedAt: timestamp,
//               isArchived: false,
//             };

//             batch.set(
//               doc(db, "enrollments", newEnrollmentId),
//               sanitizeForFirestore(newEnrollmentData),
//               { merge: true },
//             );
//             batch.update(doc(db, "cohorts", newCohortId), {
//               learnerIds: arrayUnion(learnerIdNumber),
//             });
//           }

//           // B. REMOVE FROM OLD CLASS (Ledger Deletion)
//           if (oldCohortId && oldCohortId !== "") {
//             const oldEnrollmentId = `${oldCohortId}_${learnerIdNumber}`;
//             batch.delete(doc(db, "enrollments", oldEnrollmentId));
//             batch.update(doc(db, "cohorts", oldCohortId), {
//               learnerIds: arrayRemove(learnerIdNumber),
//             });
//           }

//           // GHOST PURGE
//           batch.delete(doc(db, "enrollments", `Unassigned_${learnerIdNumber}`));
//         } else if (existingRow.enrollmentId) {
//           // 🚀 ONLY UPDATE ENROLLMENTS IF ADMIN CHANGED SPECIFIC ENROLLMENT DATA
//           const enrollmentUpdates: any = {};
//           let hasEnrollmentChanges = false;

//           if (updates.status !== undefined) {
//             enrollmentUpdates.status = updates.status;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.campusId !== undefined) {
//             enrollmentUpdates.campusId = updates.campusId;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.qualification !== undefined) {
//             enrollmentUpdates.qualification = updates.qualification;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.knowledgeModules !== undefined) {
//             enrollmentUpdates.knowledgeModules = updates.knowledgeModules;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.practicalModules !== undefined) {
//             enrollmentUpdates.practicalModules = updates.practicalModules;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.workExperienceModules !== undefined) {
//             enrollmentUpdates.workExperienceModules =
//               updates.workExperienceModules;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.trainingStartDate !== undefined) {
//             enrollmentUpdates.trainingStartDate = updates.trainingStartDate;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.trainingEndDate !== undefined) {
//             enrollmentUpdates.trainingEndDate = updates.trainingEndDate;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.verificationCode !== undefined) {
//             enrollmentUpdates.verificationCode = updates.verificationCode;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.issueDate !== undefined) {
//             enrollmentUpdates.issueDate = updates.issueDate;
//             hasEnrollmentChanges = true;
//           }
//           if (updates.isOffline !== undefined) {
//             enrollmentUpdates.isOffline = updates.isOffline;
//             hasEnrollmentChanges = true;
//           }

//           if (hasEnrollmentChanges) {
//             enrollmentUpdates.updatedAt = timestamp;
//             enrollmentUpdates.updatedBy = CURRENT_USER_ID;

//             batch.set(
//               doc(db, "enrollments", existingRow.enrollmentId),
//               sanitizeForFirestore(enrollmentUpdates),
//               { merge: true },
//             );
//           }
//         }

//         // ATOMIC COMMIT
//         await batch.commit();

//         // LOCAL STATE SYNCHRONIZATION
//         set((state) => {
//           const index = state.learners.findIndex(
//             (l) =>
//               l.id === id ||
//               l.idNumber === id ||
//               l.learnerId === id ||
//               l.authUid === id,
//           );
//           if (index !== -1) {
//             state.learners[index] = {
//               ...state.learners[index],
//               ...updates,
//               enrollmentId:
//                 isCohortChanging && newCohortId !== ""
//                   ? `${newCohortId}_${learnerIdNumber}`
//                   : state.learners[index].enrollmentId,
//             };
//           }
//           // Sync current user if they edited their own profile
//           if (
//             state.user &&
//             (state.user.uid === learnerIdNumber ||
//               state.user.uid === existingRow.authUid)
//           ) {
//             Object.assign(state.user, updates);
//           }
//         });

//         // FRESH RE-FETCH
//         if (state.learners.length > 0) {
//           await get().fetchLearners(true);
//         }
//         if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
//       } catch (systemError: any) {
//         console.error(" updateLearner Sync Failure:", systemError);
//         throw systemError;
//       }
//     },

//     // updateLearner: async (id, updates) => {
//     //   const CURRENT_USER_ID = getAuth().currentUser?.uid || "System";
//     //   const timestamp = now();

//     //   try {
//     //     const state = get();

//     //     // 🚀 FIX 1: Robust ID Matching
//     //     // Since `l.id` is often the composite Enrollment ID (e.g., Cohort_IDNumber),
//     //     // we must check all ID variations to find the correct local record.
//     //     let existingRow = state.learners.find(
//     //       (l) =>
//     //         l.id === id ||
//     //         l.learnerId === id ||
//     //         l.idNumber === id ||
//     //         l.authUid === id,
//     //     );

//     //     // 🚀 FIX 2: Database Fallback (For Learner Portal)
//     //     // If state.learners is empty (because a learner is editing their own profile), fetch directly from Firebase.
//     //     if (!existingRow) {
//     //       const docSnap = await getDoc(doc(db, "learners", id));
//     //       if (docSnap.exists()) {
//     //         existingRow = { id: docSnap.id, ...docSnap.data() } as any;
//     //       }
//     //     }

//     //     // STRICT VALIDATION: Reject update if record is totally missing.
//     //     if (!existingRow) {
//     //       throw new ReferenceError(
//     //         `Update Failed: Learner record with ID ${id} not found in database or local state.`,
//     //       );
//     //     }

//     //     // DETERMINISTIC ANCHOR: Use the physical ID Number for collection targeting.
//     //     const learnerIdNumber = existingRow.idNumber || existingRow.id;
//     //     const oldCohortId = existingRow.cohortId || "";
//     //     const newCohortId = updates.cohortId;

//     //     const batch = writeBatch(db);

//     //     // PREPARE PROFILE UPDATES (Identity)
//     //     const profileUpdates: any = {
//     //       updatedAt: timestamp,
//     //       updatedBy: CURRENT_USER_ID,
//     //     };

//     //     // Map updates to profile keys
//     //     Object.keys(updates).forEach((key) => {
//     //       if (PROFILE_KEYS.includes(key)) {
//     //         profileUpdates[key] = (updates as any)[key];
//     //       }
//     //     });

//     //     // Physical write to 'learners' collection using idNumber as key
//     //     batch.set(
//     //       doc(db, "learners", learnerIdNumber),
//     //       sanitizeForFirestore(profileUpdates),
//     //       { merge: true },
//     //     );

//     //     // HANDLE RELATIONAL SYNC (The Ledger Logic)
//     //     const isCohortChanging =
//     //       newCohortId !== undefined && newCohortId !== oldCohortId;

//     //     if (isCohortChanging) {
//     //       // A. TRANSFER TO NEW CLASS (Create New Ledger)
//     //       if (newCohortId && newCohortId !== "") {
//     //         const newEnrollmentId = `${newCohortId}_${learnerIdNumber}`;
//     //         const studentId = generateStudentId(newCohortId, newEnrollmentId);

//     //         const newEnrollmentData = {
//     //           ...existingRow,
//     //           ...updates,
//     //           id: newEnrollmentId,
//     //           learnerId: learnerIdNumber,
//     //           cohortId: newCohortId,
//     //           verificationCode:
//     //             (updates as any).verificationCode ||
//     //             existingRow.verificationCode ||
//     //             studentId,
//     //           status: "active",
//     //           enrolledAt: existingRow.createdAt || timestamp,
//     //           updatedAt: timestamp,
//     //           isArchived: false,
//     //         };

//     //         batch.set(
//     //           doc(db, "enrollments", newEnrollmentId),
//     //           sanitizeForFirestore(newEnrollmentData),
//     //           { merge: true },
//     //         );

//     //         batch.update(doc(db, "cohorts", newCohortId), {
//     //           learnerIds: arrayUnion(learnerIdNumber),
//     //         });
//     //       }

//     //       // B. REMOVE FROM OLD CLASS (Ledger Deletion)
//     //       if (oldCohortId && oldCohortId !== "") {
//     //         const oldEnrollmentId = `${oldCohortId}_${learnerIdNumber}`;
//     //         batch.delete(doc(db, "enrollments", oldEnrollmentId));

//     //         batch.update(doc(db, "cohorts", oldCohortId), {
//     //           learnerIds: arrayRemove(learnerIdNumber),
//     //         });
//     //       }

//     //       // GHOST PURGE: Delete any legacy "Unassigned" ledger docs for this human
//     //       batch.delete(doc(db, "enrollments", `Unassigned_${learnerIdNumber}`));
//     //     } else if (existingRow.enrollmentId) {
//     //       // ─── STANDARD LEDGER UPDATE (No Class Change) ───
//     //       const enrollmentUpdates: any = {
//     //         updatedAt: timestamp,
//     //         updatedBy: CURRENT_USER_ID,
//     //       };

//     //       if (updates.status) enrollmentUpdates.status = updates.status;
//     //       if (updates.campusId) enrollmentUpdates.campusId = updates.campusId;
//     //       if (updates.qualification)
//     //         enrollmentUpdates.qualification = updates.qualification;
//     //       if (updates.knowledgeModules)
//     //         enrollmentUpdates.knowledgeModules = updates.knowledgeModules;
//     //       if (updates.practicalModules)
//     //         enrollmentUpdates.practicalModules = updates.practicalModules;
//     //       if (updates.workExperienceModules)
//     //         enrollmentUpdates.workExperienceModules =
//     //           updates.workExperienceModules;
//     //       if (updates.trainingStartDate)
//     //         enrollmentUpdates.trainingStartDate = updates.trainingStartDate;
//     //       if (updates.trainingEndDate)
//     //         enrollmentUpdates.trainingEndDate = updates.trainingEndDate;
//     //       if (updates.verificationCode)
//     //         enrollmentUpdates.verificationCode = updates.verificationCode;
//     //       if (updates.issueDate)
//     //         enrollmentUpdates.issueDate = updates.issueDate;
//     //       if (updates.isOffline !== undefined)
//     //         enrollmentUpdates.isOffline = updates.isOffline;

//     //       batch.set(
//     //         doc(db, "enrollments", existingRow.enrollmentId),
//     //         sanitizeForFirestore(enrollmentUpdates),
//     //         { merge: true },
//     //       );
//     //     }

//     //     // ATOMIC COMMIT
//     //     await batch.commit();

//     //     // LOCAL STATE SYNCHRONIZATION
//     //     set((state) => {
//     //       const index = state.learners.findIndex(
//     //         (l) =>
//     //           l.id === id ||
//     //           l.idNumber === id ||
//     //           l.learnerId === id ||
//     //           l.authUid === id,
//     //       );
//     //       if (index !== -1) {
//     //         state.learners[index] = {
//     //           ...state.learners[index],
//     //           ...updates,
//     //           enrollmentId:
//     //             isCohortChanging && newCohortId !== ""
//     //               ? `${newCohortId}_${learnerIdNumber}`
//     //               : state.learners[index].enrollmentId,
//     //         };
//     //       }
//     //       // Sync current user if they edited their own profile
//     //       if (
//     //         state.user &&
//     //         (state.user.uid === learnerIdNumber ||
//     //           state.user.uid === existingRow.authUid)
//     //       ) {
//     //         Object.assign(state.user, updates);
//     //       }
//     //     });

//     //     // 6. 🚿 FRESH RE-FETCH (Only if we are in the Admin panel where state.learners is used)
//     //     if (state.learners.length > 0) {
//     //       await get().fetchLearners(true);
//     //     }
//     //     if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
//     //   } catch (systemError: any) {
//     //     console.error(" updateLearner Sync Failure:", systemError);
//     //     throw systemError;
//     //   }
//     // },
//     // updateLearner: async (id, updates) => {
//     //   const CURRENT_USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//     //   try {
//     //     const existingRow = get().learners.find((l) => l.id === id);

//     //     const learnerId = existingRow?.learnerId || id;
//     //     const enrollmentId = existingRow?.enrollmentId || null;

//     //     const profileUpdates: any = {
//     //       updatedAt: now(),
//     //       updatedBy: CURRENT_USER_ID,
//     //     };
//     //     const enrollmentUpdates: any = {
//     //       updatedAt: now(),
//     //       updatedBy: CURRENT_USER_ID,
//     //     };
//     //     let hasProfileUpdate = false;
//     //     let hasEnrollmentUpdate = false;

//     //     Object.keys(updates).forEach((key) => {
//     //       if (PROFILE_KEYS.includes(key)) {
//     //         profileUpdates[key] = (updates as any)[key];
//     //         hasProfileUpdate = true;
//     //       } else {
//     //         enrollmentUpdates[key] = (updates as any)[key];
//     //         hasEnrollmentUpdate = true;
//     //       }
//     //     });

//     //     // ROOT FIX: Force synchronization of critical mapping fields to the Ledger too!
//     //     if (updates.cohortId !== undefined) {
//     //       enrollmentUpdates.cohortId = updates.cohortId;
//     //       hasEnrollmentUpdate = true;
//     //     }
//     //     if (updates.campusId !== undefined) {
//     //       enrollmentUpdates.campusId = updates.campusId;
//     //       hasEnrollmentUpdate = true;
//     //     }
//     //     if (updates.qualification !== undefined) {
//     //       enrollmentUpdates.qualification = updates.qualification;
//     //       hasEnrollmentUpdate = true;
//     //     }

//     //     const batch = writeBatch(db);

//     //     if (hasProfileUpdate && learnerId) {
//     //       batch.set(doc(db, "learners", learnerId), profileUpdates, {
//     //         merge: true,
//     //       });
//     //     }

//     //     if (hasEnrollmentUpdate) {
//     //       if (enrollmentId) {
//     //         batch.set(doc(db, "enrollments", enrollmentId), enrollmentUpdates, {
//     //           merge: true,
//     //         });
//     //       } else {
//     //         // Fallback if ledger record somehow doesn't exist
//     //         batch.set(doc(db, "learners", learnerId), enrollmentUpdates, {
//     //           merge: true,
//     //         });
//     //       }
//     //     }

//     //     await batch.commit();

//     //     set((state) => {
//     //       const index = state.learners.findIndex((l) => l.id === id);
//     //       if (index !== -1) {
//     //         state.learners[index] = { ...state.learners[index], ...updates };
//     //       }
//     //       if (state.user && state.user.uid === learnerId) {
//     //         state.user = { ...state.user, ...updates };
//     //       }
//     //     });
//     //   } catch (error) {
//     //     console.error("Failed to update learner", error);
//     //     throw error;
//     //   }
//     // },

//     // STRICT ENROLLMENT GATEKEEPER (The Ledger Sync)
//     enrollLearnerInCohort: async (
//       learnerId: string,
//       cohortId: string,
//       programmeId: string,
//     ) => {
//       // 1.  STRICT VALIDATION: Reject invalid assignment attempts immediately
//       // We do not allow the birth of "Unassigned" ghosts.
//       // If the cohort is missing, the process must stop here.
//       if (!cohortId || cohortId.trim() === "" || cohortId === "Unassigned") {
//         throw new Error(
//           "System Validation Error: A valid target Cohort Selection is strictly required for enrollment.",
//         );
//       }

//       if (!learnerId || learnerId.trim() === "") {
//         throw new Error(
//           "System Validation Error: Learner Identity (learnerId) is missing.",
//         );
//       }

//       const USER_ID = getAuth().currentUser?.uid || "System";

//       try {
//         const timestamp = now();
//         const batch = writeBatch(db);

//         //  DETERMINISTIC LEDGER ID
//         const enrollmentId = `${cohortId}_${learnerId}`;

//         // GENERATE OFFICIAL STUDENT ID
//         const studentId = generateStudentId(cohortId, enrollmentId);

//         // INITIALIZE REGISTRATION LEDGER
//         const enrollmentData = {
//           id: enrollmentId,
//           learnerId: learnerId,
//           cohortId: cohortId,
//           programmeId: programmeId || "",
//           status: "active",
//           verificationCode: studentId,
//           enrolledAt: timestamp,
//           updatedAt: timestamp,
//           assignedBy: USER_ID,
//           isArchived: false,
//         };

//         batch.set(
//           doc(db, "enrollments", enrollmentId),
//           sanitizeForFirestore(enrollmentData),
//           { merge: true },
//         );
//         //  UPDATE HUMAN PROFILE POINTER
//         // We update the 'learners' collection so the profile knows which class it belongs to.
//         batch.update(doc(db, "learners", learnerId), {
//           cohortId: cohortId,
//           updatedAt: timestamp,
//           updatedBy: USER_ID,
//         });

//         // UPDATE COHORT CLASS REGISTER
//         // We ensure the cohort document itself has the learner's ID in its member list.
//         batch.update(doc(db, "cohorts", cohortId), {
//           learnerIds: arrayUnion(learnerId),
//           updatedAt: timestamp,
//         });

//         //  GHOST PURGE
//         // If this learner previously had a placeholder "Unassigned" ledger entry,
//         // we physically destroy it now to keep the database pristine.
//         batch.delete(doc(db, "enrollments", `Unassigned_${learnerId}`));

//         // ATOMIC COMMIT
//         // All three collections are updated or the entire operation fails.
//         await batch.commit();

//         //  SYNCHRONIZE LOCAL STATE
//         // Fetch fresh data for both Learners and Cohorts to ensure the UI reflects the change.
//         await get().fetchLearners(true);
//         if ((get() as any).fetchCohorts) {
//           await (get() as any).fetchCohorts();
//         }

//         console.log(
//           `Ledger Sync Complete: Learner ${learnerId} enrolled in ${cohortId}`,
//         );
//       } catch (systemError: any) {
//         // PROPAGATE SYSTEM ERROR: Log raw failure and throw to UI
//         console.error(" Critical Enrollment Failure:", {
//           code: systemError.code,
//           message: systemError.message,
//           learnerId,
//           cohortId,
//         });

//         throw systemError;
//       }
//     },

//     // enrollLearnerInCohort: async (
//     //   learnerId: string,
//     //   cohortId: string,
//     //   programmeId: string,
//     // ) => {
//     //   try {
//     //     const timestamp = now();
//     //     const batch = writeBatch(db);

//     //     // UPGRADE: Official Ledger Pattern
//     //     const enrollmentId = `${cohortId}_${learnerId}`;

//     //     // Create formal enrollment record
//     //     batch.set(
//     //       doc(db, "enrollments", enrollmentId),
//     //       {
//     //         id: enrollmentId,
//     //         learnerId: learnerId,
//     //         cohortId: cohortId,
//     //         programmeId: programmeId,
//     //         status: "active",
//     //         enrolledAt: timestamp,
//     //         assignedBy: "Manual-UI",
//     //       },
//     //       { merge: true },
//     //     );

//     //     // Update Learner Pointer
//     //     batch.set(
//     //       doc(db, "learners", learnerId),
//     //       {
//     //         cohortId: cohortId,
//     //         updatedAt: timestamp,
//     //       },
//     //       { merge: true },
//     //     );

//     //     // Update Cohort Member List
//     //     batch.update(doc(db, "cohorts", cohortId), {
//     //       learnerIds: arrayUnion(learnerId),
//     //     });

//     //     await batch.commit();

//     //     await get().fetchLearners(true);
//     //     if ((get() as any).fetchCohorts) {
//     //       await (get() as any).fetchCohorts();
//     //     }
//     //   } catch (error) {
//     //     console.error("Error enrolling learner:", error);
//     //     throw error;
//     //   }
//     // },

//     dropLearnerFromCohort: async (
//       learnerId: string,
//       cohortId: string,
//       reason: string,
//     ) => {
//       try {
//         const batch = writeBatch(db);
//         const timestamp = now();

//         // UPGRADE: Official Ledger Pattern
//         const enrollmentId = `${cohortId}_${learnerId}`;

//         batch.set(
//           doc(db, "enrollments", enrollmentId),
//           {
//             status: "dropped",
//             exitDate: timestamp,
//             exitReason: reason,
//             updatedAt: timestamp,
//           },
//           { merge: true },
//         );

//         batch.set(
//           doc(db, "learners", learnerId),
//           {
//             cohortId: "Unassigned", // Move them out of the active cohort UI
//             status: "dropped",
//             updatedAt: timestamp,
//           },
//           { merge: true },
//         );

//         await batch.commit();
//         await get().fetchLearners(true);
//       } catch (error) {
//         console.error("Error dropping learner from cohort:", error);
//         throw error;
//       }
//     },

//     assignAssessmentToLearner: async (assessmentTemplate, learner) => {
//       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//       try {
//         const timestamp = now();
//         const targetCohortId = learner.cohortId || "Unassigned";
//         const targetHumanId = learner.learnerId || learner.id;

//         const submissionData: any = {
//           assessmentId: assessmentTemplate.id,
//           title: assessmentTemplate.title,
//           type: assessmentTemplate.type,
//           moduleType: assessmentTemplate.moduleType || "knowledge",
//           moduleNumber: assessmentTemplate.moduleNumber || "",
//           learnerId: targetHumanId,
//           authUid: learner.authUid || targetHumanId, // VERY IMPORTANT: Carry authUid into manual assignments
//           enrollmentId: learner.enrollmentId || learner.id,
//           cohortId: targetCohortId,
//           qualificationName: learner.qualification?.name || "",
//           status: "not_started",
//           assignedAt: timestamp,
//           marks: 0,
//           totalMarks: assessmentTemplate.totalMarks || 0,
//           createdAt: timestamp,
//           createdBy: USER_ID,
//         };

//         if (
//           assessmentTemplate.moduleType === "workplace" ||
//           assessmentTemplate.moduleType === "qcto_workplace"
//         ) {
//           if (learner.mentorId) submissionData.mentorId = learner.mentorId;
//           if (learner.employerId)
//             submissionData.employerId = learner.employerId;
//         }

//         const customId = `${targetCohortId}_${targetHumanId}_${assessmentTemplate.id}`;

//         await setDoc(doc(db, "learner_submissions", customId), submissionData, {
//           merge: true,
//         });

//         return customId;
//       } catch (error) {
//         console.error("Assignment error:", error);
//         throw error;
//       }
//     },

//     archiveLearner: async (id: string) => {
//       try {
//         const existingRow = get().learners.find((l) => l.id === id);
//         if (!existingRow) return;

//         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
//         const enrolSnap = await getDoc(enrolRef);

//         if (enrolSnap.exists()) {
//           await updateDoc(enrolRef, { isArchived: true, updatedAt: now() });
//         } else {
//           await updateDoc(doc(db, "learners", existingRow.learnerId), {
//             isArchived: true,
//             updatedAt: now(),
//           });
//         }

//         set((state) => {
//           const idx = state.learners.findIndex((l) => l.id === id);
//           if (idx !== -1) state.learners[idx].isArchived = true;
//         });
//       } catch (error) {
//         console.error(error);
//       }
//     },

//     deleteLearnerPermanent: async (id, audit) => {
//       try {
//         const existingRow = get().learners.find((l) => l.id === id);
//         if (!existingRow)
//           throw new Error("Learner record not found in local state.");

//         const batch = writeBatch(db);
//         const timestamp = new Date().toISOString();

//         const auditRef = doc(collection(db, "audit_logs"));
//         batch.set(auditRef, {
//           action: "PERMANENT_DELETE",
//           entityType: "LEARNER_ENROLLMENT",
//           entityId: id,
//           learnerName: existingRow.fullName,
//           idNumber: existingRow.idNumber,
//           cohortId: existingRow.cohortId,
//           reason: audit.reason,
//           deletedBy: audit.adminId,
//           deletedByName: audit.adminName,
//           deletedAt: timestamp,
//           dataSnapshot: existingRow,
//         });

//         const enrolId = existingRow.enrollmentId || id;
//         batch.delete(doc(db, "enrollments", enrolId));

//         const humanId = existingRow.learnerId || id;
//         batch.delete(doc(db, "learners", humanId));

//         const subQ = query(
//           collection(db, "learner_submissions"),
//           where("enrollmentId", "==", enrolId),
//         );
//         const subSnap = await getDocs(subQ);
//         subSnap.forEach((subDoc) => {
//           batch.delete(subDoc.ref);
//         });

//         await batch.commit();

//         set((state) => {
//           state.learners = state.learners.filter((l) => l.id !== id);
//         });
//       } catch (error) {
//         console.error("Failed to permanently delete learner:", error);
//         throw error;
//       }
//     },

//     restoreLearner: async (id: string) => {
//       try {
//         const existingRow = get().learners.find((l) => l.id === id);
//         if (!existingRow) return;

//         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
//         const enrolSnap = await getDoc(enrolRef);

//         if (enrolSnap.exists()) {
//           await updateDoc(enrolRef, { isArchived: false, updatedAt: now() });
//         } else {
//           await updateDoc(doc(db, "learners", existingRow.learnerId), {
//             isArchived: false,
//             updatedAt: now(),
//           });
//         }

//         set((state) => {
//           const idx = state.learners.findIndex((l) => l.id === id);
//           if (idx !== -1) state.learners[idx].isArchived = false;
//         });
//       } catch (error) {
//         console.error(error);
//       }
//     },

//     archiveCohort: async (year: string) => {
//       const { learners } = get();
//       const batch = writeBatch(db);
//       let count = 0;

//       for (const l of learners) {
//         const learnerYear = l.trainingStartDate
//           ? l.trainingStartDate.substring(0, 4)
//           : "";
//         if (learnerYear === year && !l.isArchived) {
//           const enrolRef = doc(db, "enrollments", l.enrollmentId);
//           const enrolSnap = await getDoc(enrolRef);
//           if (enrolSnap.exists()) {
//             batch.update(enrolRef, { isArchived: true, updatedAt: now() });
//           } else {
//             batch.update(doc(db, "learners", l.learnerId), {
//               isArchived: true,
//               updatedAt: now(),
//             });
//           }
//           count++;
//         }
//       }

//       if (count > 0) {
//         await batch.commit();
//         set((state) => {
//           state.learners.forEach((l) => {
//             if (l.trainingStartDate?.startsWith(year)) l.isArchived = true;
//           });
//         });
//         return { count };
//       } else {
//         return { count: 0 };
//       }
//     },

//     // ==================== STAGING (DRAFTS) ====================
//     stagingLearners: [],

//     // fetchStagingLearners: async () => {
//     //   try {
//     //     const q = query(
//     //       collection(db, "staging_learners"),
//     //       orderBy("fullName"),
//     //     );
//     //     const snapshot = await getDocs(q);
//     //     const list = snapshot.docs.map(
//     //       (doc) => ({ ...doc.data(), id: doc.id }) as DashboardLearner,
//     //     );
//     //     set((state) => {
//     //       state.stagingLearners = list;
//     //     });
//     //   } catch (error) {
//     //     console.error("Failed to fetch staging:", error);
//     //   }
//     // },
//     fetchStagingLearners: async () => {
//       try {
//         const q = query(
//           collection(db, "staging_learners"),
//           orderBy("fullName"),
//         );
//         const snapshot = await getDocs(q);
//         const list = snapshot.docs.map(
//           (doc) => ({ ...doc.data(), id: doc.id }) as DashboardLearner,
//         );

//         // 🚀 DIAGNOSTIC PRINT: Inspect the raw records currently sitting in Staging
//         // console.log("📥 [Staging Debug] Raw Staging Queue Snapshot:");
//         if (list.length === 0) {
//           console.log("   (Staging queue is completely empty)");
//         } else {
//           // list.forEach((stagedRow, idx) => {
//           //   console.log(`   [Row ${idx + 1}] Document ID: ${stagedRow.id}`);
//           //   console.log(
//           //     `     - fullName: "${stagedRow.fullName || "🛑 MISSING"}"`,
//           //   );
//           //   console.log(
//           //     `     - idNumber: "${stagedRow.idNumber || "🛑 MISSING"}"`,
//           //   );
//           //   console.log(`     - email:    "${stagedRow.email || "None"}"`);
//           //   console.log(
//           //     `     - cohortId: "${stagedRow.cohortId || "None (Dormant Stack)"}"`,
//           //   );
//           //   console.log("     - full payload attributes:", stagedRow);
//           // });
//         }

//         set((state) => {
//           state.stagingLearners = list;
//         });
//       } catch (error) {
//         console.error(
//           "[Staging Debug] Failed to fetch staging database:",
//           error,
//         );
//       }
//     },

//     // BULLETPROOF ENROLLMENT ENGINE (Filters scientific notation anomalies & handles Cloud call failures)
//     approveStagingLearners: async (learnersToApprove, mode = "standard") => {
//       set({ learnersLoading: true, learnersError: null });
//       const USER_ID = getAuth().currentUser?.uid || "System";
//       const functions = getFunctions();
//       const createAccountFn = httpsCallable(functions, "createLearnerAccount");

//       // console.log(
//       //   `🚀 [Approval Loop Initiated] Target Count: ${learnersToApprove.length} | Mode: "${mode}"`,
//       // );

//       try {
//         const batch = writeBatch(db);
//         const approvedIds = new Set<string>();

//         for (const l of learnersToApprove) {
//           try {
//             // console.log(
//             //   `⚡ [Processing Staged Row] Checking data for: "${l.fullName || "Unknown Name"}"`,
//             // );

//             // 🚀 HOTFIX: Detect corrupted Excel floating-point scientific expressions
//             const isScientificNotation = /E\+/i.test(l.idNumber || "");

//             // 1. STRICT DATA INTEGRITY CHECK: Drop invalid records into quarantine stack instantly
//             if (
//               !l.idNumber ||
//               !l.fullName ||
//               l.idNumber.trim() === "" ||
//               l.fullName.trim() === "" ||
//               isScientificNotation
//             ) {
//               console.warn(
//                 `🛑 [Approval Warning] Skipping Row! Data structure violation detected. Name: "${l.fullName}", ID: "${l.idNumber}" ${
//                   isScientificNotation
//                     ? "(Excel Floating-Point Truncation Error)"
//                     : ""
//                 }`,
//               );
//               continue; // Keeps row quarantined safely inside the Staging Area
//             }

//             // DETERMINISTIC KEYING: Anchor the system identity profile directly to the ID Number
//             const profileId = l.idNumber.trim();
//             let trueAuthUid = profileId; // Fallback to ID pointer if Auth cloud functions crash
//             let isNewUser = true;

//             // 2. COLLISION CHECK: Inspect live registry before building duplicates
//             const existingRef = doc(db, "learners", profileId);
//             const existingSnap = await getDoc(existingRef);

//             if (existingSnap.exists()) {
//               const existingData = existingSnap.data();
//               trueAuthUid = existingData.authUid || profileId;
//               isNewUser = false;
//             }

//             // 3. SECURE AUTHENTICATION ACCOUNT GENERATION
//             if (
//               mode === "standard" &&
//               isNewUser &&
//               l.email &&
//               l.email.trim() !== ""
//             ) {
//               try {
//                 const result = await createAccountFn({
//                   email: l.email,
//                   fullName: l.fullName,
//                   role: "learner",
//                   password: "TemporaryPassword123!",
//                 });
//                 const data = result.data as any;
//                 if (data.success && data.uid) {
//                   trueAuthUid = data.uid;
//                   console.log(
//                     `   - Account provision successful. Generated uid: ${trueAuthUid}`,
//                   );
//                 }
//               } catch (authErr) {
//                 // Intercept 500 mailer failures and step down to a 'pending' setup fallback smoothly
//                 console.error(
//                   `   - ⚠️ Cloud function failed or timed out for ${l.email}. Continuing as pending fallback.`,
//                   authErr,
//                 );
//               }
//             }

//             // Resolve target cohort string structure safely
//             const targetCohortId =
//               l.cohortId && l.cohortId !== "Unassigned" ? l.cohortId : "";

//             // 4. GENERATE CRITICAL HUMAN IDENTITY DATA
//             const profileData: any = {
//               ...l,
//               id: profileId,
//               learnerId: profileId,
//               idNumber: profileId,
//               authUid: trueAuthUid,
//               cohortId: targetCohortId, // Pointer used for frontend directory filtration
//               isBootcamp: mode === "shadow",
//               isOffline: mode === "offline",
//               updatedAt: new Date().toISOString(),
//               updatedBy: USER_ID,
//             };

//             if (isNewUser) {
//               profileData.createdAt = new Date().toISOString();
//               profileData.createdBy = USER_ID;
//               profileData.authStatus =
//                 trueAuthUid !== profileId ? "active" : "pending";
//               profileData.profileCompleted = false;
//             }

//             console.log(
//               `   - Queueing profile payload for document path: learners/${profileId}`,
//             );
//             batch.set(
//               doc(db, "learners", profileId),
//               sanitizeForFirestore(profileData),
//               { merge: true },
//             );

//             // 5. SECURE RELATIONAL LEDGER SYNC (Guarantees no orphaned records)
//             if (targetCohortId && targetCohortId !== "") {
//               const enrollmentId = `${targetCohortId}_${profileId}`;
//               const studentId = generateStudentId(targetCohortId, enrollmentId);

//               const enrollmentData: any = {
//                 id: enrollmentId,
//                 enrollmentId: enrollmentId,
//                 learnerId: profileId, // Locked anchor mapping prevents "undefined" relational mismatch flags
//                 cohortId: targetCohortId,
//                 qualification: l.qualification || {},
//                 status: "active",
//                 verificationCode: l.verificationCode || studentId,
//                 isDraft: false,
//                 isArchived: false,
//                 isBootcamp: mode === "shadow",
//                 isOffline: mode === "offline",
//                 enrolledAt: new Date().toISOString(),
//                 updatedAt: new Date().toISOString(),
//                 assignedBy: USER_ID,
//                 practicalModules: l.practicalModules || [],
//                 knowledgeModules: l.knowledgeModules || [],
//                 workExperienceModules: l.workExperienceModules || [],
//               };

//               console.log(
//                 `   - Queueing enrollment ledger map for document path: enrollments/${enrollmentId}`,
//               );
//               batch.set(
//                 doc(db, "enrollments", enrollmentId),
//                 sanitizeForFirestore(enrollmentData),
//                 { merge: true },
//               );

//               // Update primary cohort class lists array
//               batch.update(doc(db, "cohorts", targetCohortId), {
//                 learnerIds: arrayUnion(profileId),
//               });
//             }

//             // 6. CLEAR STAGING QUEUE ROW
//             batch.delete(doc(db, "staging_learners", l.id));
//             approvedIds.add(l.id);
//             console.log(
//               `✅ [Row Finished] Clean validation compile complete for ${profileId}`,
//             );
//           } catch (itemError) {
//             console.error(
//               `❌ [Row Fatal Error] Crash handling record ${l.idNumber || "Unknown"}:`,
//               itemError,
//             );
//           }
//         }

//         console.log(
//           "💾 [Atomic Commit] Handing batch state off to Firestore transactions...",
//         );
//         await batch.commit();
//         console.log("🎉 [Batch Saved] Server-side storage arrays locked in.");

//         set((state) => {
//           state.stagingLearners = state.stagingLearners.filter(
//             (l) => !approvedIds.has(l.id),
//           );
//           state.learnersLoading = false;
//         });

//         await get().fetchLearners(true);
//         if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
//       } catch (systemError: any) {
//         console.error(
//           "❌ [Critical Batch Crash] Staging execution context broke down entirely:",
//           systemError,
//         );
//         set({ learnersLoading: false });
//         throw systemError;
//       }
//     },

//     // // BULLETPROOF APPROVAL LOGIC (Strict Identity Only)
//     // approveStagingLearners: async (learnersToApprove) => {
//     //   set({ learnersLoading: true });
//     //   const USER_ID = getAuth().currentUser?.uid || "System";
//     //   const functions = getFunctions();
//     //   const createAccountFn = httpsCallable(functions, "createLearnerAccount");

//     //   try {
//     //     const batch = writeBatch(db);
//     //     const approvedIds = new Set<string>();

//     //     for (const l of learnersToApprove) {
//     //       try {
//     //         // 1. STRICT VALIDATION: Reject corrupted staged data immediately
//     //         if (
//     //           !l.idNumber ||
//     //           !l.fullName ||
//     //           l.idNumber.trim() === "" ||
//     //           l.fullName.trim() === ""
//     //         ) {
//     //           console.warn(
//     //             " Skipping invalid staged learner (missing ID or Name):",
//     //             l.id,
//     //           );
//     //           continue;
//     //         }

//     //         // DETERMINISTIC ANCHOR: The ID Number is the Document ID
//     //         const profileId = l.idNumber.trim();
//     //         let trueAuthUid = profileId; // Default to ID number if Auth is pending
//     //         let isNewUser = true;

//     //         // 2. CHECK IF HUMAN ALREADY EXISTS (Prevents duplicates)
//     //         const existingRef = doc(db, "learners", profileId);
//     //         const existingSnap = await getDoc(existingRef);

//     //         if (existingSnap.exists()) {
//     //           const existingData = existingSnap.data();
//     //           trueAuthUid = existingData.authUid || profileId;
//     //           isNewUser = false;
//     //         }

//     //         // 3. SECURE AUTHENTICATION CREATION
//     //         if (isNewUser && l.email && l.email.trim() !== "") {
//     //           try {
//     //             const result = await createAccountFn({
//     //               email: l.email,
//     //               fullName: l.fullName,
//     //               role: "learner",
//     //               password: "TemporaryPassword123!",
//     //             });
//     //             const data = result.data as any;
//     //             if (data.success && data.uid) {
//     //               trueAuthUid = data.uid;
//     //             }
//     //           } catch (authErr) {
//     //             console.error(
//     //               `Auth creation failed for ${l.email}, continuing as pending.`,
//     //               authErr,
//     //             );
//     //           }
//     //         }

//     //         // 4. EXPLICIT PROFILE MAPPING (The Human Identity)
//     //         // We force cohortId to be empty. They are strictly Dormant upon import.
//     //         const profileData: any = {
//     //           ...l, // Spread imported demographics/data
//     //           id: profileId,
//     //           learnerId: profileId,
//     //           authUid: trueAuthUid,
//     //           cohortId: "",
//     //           updatedAt: new Date().toISOString(),
//     //           updatedBy: USER_ID,
//     //         };

//     //         if (isNewUser) {
//     //           profileData.createdAt = new Date().toISOString();
//     //           profileData.createdBy = USER_ID;
//     //           profileData.authStatus =
//     //             trueAuthUid !== profileId ? "active" : "pending";
//     //         }

//     //         const cleanProfile = sanitizeForFirestore(profileData);

//     //         // Write to the Learners collection (Anchored to ID Number)
//     //         batch.set(doc(db, "learners", profileId), cleanProfile, {
//     //           merge: true,
//     //         });

//     //         //  STEP 5 ENROLLMENT LEDGER LOGIC HAS BEEN COMPLETELY REMOVED

//     //         // 5. CLEANUP: Delete from Staging
//     //         batch.delete(doc(db, "staging_learners", l.id));

//     //         approvedIds.add(l.id);
//     //       } catch (itemError) {
//     //         // Log individual learner errors but continue the loop for others
//     //         console.error(
//     //           `Failed processing staged learner ${l.idNumber}:`,
//     //           itemError,
//     //         );
//     //       }
//     //     }

//     //     // 6. COMMIT ALL CHANGES ATOMICALLY
//     //     await batch.commit();

//     //     // 7. UPDATE LOCAL STATE
//     //     set((state) => {
//     //       state.stagingLearners = state.stagingLearners.filter(
//     //         (l) => !approvedIds.has(l.id),
//     //       );
//     //       state.learnersLoading = false;
//     //     });

//     //     // 8. REFRESH LIVE DATABASE VIEW
//     //     await get().fetchLearners(true);
//     //   } catch (systemError: any) {
//     //     // CATCH SYSTEM ERROR: Propagate the raw system-defined error object
//     //     console.error("System Transaction Failed in approveStagingLearners:", {
//     //       code: systemError.code,
//     //       message: systemError.message,
//     //     });

//     //     set({ learnersLoading: false });

//     //     // Propagate to the UI to handle specific error feedback
//     //     throw systemError;
//     //   }
//     // },

//     // // // BULLETPROOF APPROVAL LOGIC (Registration Ledger Pattern)
//     // // // BULLETPROOF APPROVAL LOGIC (Registration Ledger Pattern)
//     // // // BULLETPROOF APPROVAL LOGIC (Registration Ledger Pattern)
//     // // approveStagingLearners: async (learnersToApprove) => {
//     // //   set({ learnersLoading: true });
//     // //   const USER_ID = getAuth().currentUser?.uid || "System";
//     // //   const functions = getFunctions();
//     // //   const createAccountFn = httpsCallable(functions, "createLearnerAccount");

//     // //   try {
//     // //     const batch = writeBatch(db);
//     // //     const approvedIds = new Set<string>();

//     // //     for (const l of learnersToApprove) {
//     // //       try {
//     // //         // 1. STRICT VALIDATION: Reject corrupted staged data immediately
//     // //         if (
//     // //           !l.idNumber ||
//     // //           !l.fullName ||
//     // //           l.idNumber.trim() === "" ||
//     // //           l.fullName.trim() === ""
//     // //         ) {
//     // //           console.warn(
//     // //             " Skipping invalid staged learner (missing ID or Name):",
//     // //             l.id,
//     // //           );
//     // //           continue;
//     // //         }

//     // //         // DETERMINISTIC ANCHOR: The ID Number is the Document ID
//     // //         const profileId = l.idNumber.trim();
//     // //         let trueAuthUid = profileId; // Default to ID number if Auth is pending
//     // //         let isNewUser = true;

//     // //         // 2. CHECK IF HUMAN ALREADY EXISTS (Prevents duplicates)
//     // //         const existingRef = doc(db, "learners", profileId);
//     // //         const existingSnap = await getDoc(existingRef);

//     // //         if (existingSnap.exists()) {
//     // //           const existingData = existingSnap.data();
//     // //           trueAuthUid = existingData.authUid || profileId;
//     // //           isNewUser = false;
//     // //         }

//     // //         // 3. SECURE AUTHENTICATION CREATION
//     // //         if (isNewUser && l.email && l.email.trim() !== "") {
//     // //           try {
//     // //             const result = await createAccountFn({
//     // //               email: l.email,
//     // //               fullName: l.fullName,
//     // //               role: "learner",
//     // //               password: "TemporaryPassword123!",
//     // //             });
//     // //             const data = result.data as any;
//     // //             if (data.success && data.uid) {
//     // //               trueAuthUid = data.uid;
//     // //             }
//     // //           } catch (authErr) {
//     // //             console.error(
//     // //               `Auth creation failed for ${l.email}, continuing as pending.`,
//     // //               authErr,
//     // //             );
//     // //           }
//     // //         }

//     // //         // NO FALLBACKS: cohortId is either a real ID or an empty string (Dormant)
//     // //         const targetCohortId =
//     // //           l.cohortId && l.cohortId !== "Unassigned" ? l.cohortId : "";
//     // //         console.log("CHCHDHECKIGL )): ", targetCohortId);

//     // //         // 4. EXPLICIT PROFILE MAPPING (The Human Identity)
//     // //         const profileData: any = {
//     // //           ...l, // Spread imported demographics/data
//     // //           id: profileId,
//     // //           learnerId: profileId,
//     // //           authUid: trueAuthUid,
//     // //           cohortId: targetCohortId, // Pointer for UI filtering only
//     // //           updatedAt: new Date().toISOString(),
//     // //           updatedBy: USER_ID,
//     // //         };

//     // //         if (isNewUser) {
//     // //           profileData.createdAt = new Date().toISOString();
//     // //           profileData.createdBy = USER_ID;
//     // //           profileData.authStatus =
//     // //             trueAuthUid !== profileId ? "active" : "pending";
//     // //         }

//     // //         const cleanProfile = sanitizeForFirestore(profileData);

//     // //         // Write to the Learners collection (Anchored to ID Number)
//     // //         batch.set(doc(db, "learners", profileId), cleanProfile, {
//     // //           merge: true,
//     // //         });

//     // //         // 5. CONDITIONAL ENROLLMENT MAPPING (The Registration Ledger)
//     // //         // THE CURE: Only create an enrollment document if they have a real cohortId
//     // //         if (targetCohortId !== "") {
//     // //           const enrollmentId = `${targetCohortId}_${profileId}`;
//     // //           console.log("CHCHDHECKIGL: ", enrollmentId);

//     // //           const enrollmentData: any = {
//     // //             id: enrollmentId,
//     // //             learnerId: profileId,
//     // //             cohortId: targetCohortId,
//     // //             qualification: l.qualification || {},
//     // //             practicalModules: l.practicalModules || [],
//     // //             knowledgeModules: l.knowledgeModules || [],
//     // //             workExperienceModules: l.workExperienceModules || [],
//     // //             trainingStartDate: l.trainingStartDate || "",
//     // //             eisaAdmission: l.eisaAdmission || false,
//     // //             issueDate: l.issueDate || "",
//     // //             verificationCode: l.verificationCode || "",
//     // //             status: "active",
//     // //             isDraft: false,
//     // //             isArchived: false,
//     // //             approvedAt: new Date().toISOString(),
//     // //             approvedBy: USER_ID,
//     // //             createdAt: new Date().toISOString(),
//     // //             createdBy: USER_ID,
//     // //           };

//     // //           const cleanEnrollment = sanitizeForFirestore(enrollmentData);
//     // //           const newEnrollmentRef = doc(db, "enrollments", enrollmentId);
//     // //           batch.set(newEnrollmentRef, cleanEnrollment, { merge: true });

//     // //           // Update Class Register in the cohorts collection
//     // //           batch.update(doc(db, "cohorts", targetCohortId), {
//     // //             learnerIds: arrayUnion(profileId),
//     // //           });
//     // //         }

//     // //         // 6. CLEANUP: Delete from Staging
//     // //         batch.delete(doc(db, "staging_learners", l.id));

//     // //         approvedIds.add(l.id);
//     // //       } catch (itemError) {
//     // //         // Log individual learner errors but continue the loop for others
//     // //         console.error(
//     // //           `Failed processing staged learner ${l.idNumber}:`,
//     // //           itemError,
//     // //         );
//     // //       }
//     // //     }

//     // //     // 7. COMMIT ALL CHANGES ATOMICALLY
//     // //     // This throws a system-defined error if security rules or connectivity fail
//     // //     await batch.commit();

//     // //     // 8. UPDATE LOCAL STATE
//     // //     set((state) => {
//     // //       state.stagingLearners = state.stagingLearners.filter(
//     // //         (l) => !approvedIds.has(l.id),
//     // //       );
//     // //       state.learnersLoading = false;
//     // //     });

//     // //     // 9. REFRESH LIVE DATABASE VIEW
//     // //     await get().fetchLearners(true);
//     // //     if ((get() as any).fetchCohorts) await (get() as any).fetchCohorts();
//     // //   } catch (systemError: any) {
//     // //     // CATCH SYSTEM ERROR: Propagate the raw system-defined error object
//     // //     console.error("System Transaction Failed in approveStagingLearners:", {
//     // //       code: systemError.code,
//     // //       message: systemError.message,
//     // //     });

//     // //     set({ learnersLoading: false });

//     // //     // Propagate to the UI to handle specific error feedback
//     // //     throw systemError;
//     // //   }
//     // // },

//     // // // BULLETPROOF APPROVAL LOGIC (Registration Ledger Pattern)
//     // // approveStagingLearners: async (learnersToApprove) => {
//     // //   set({ learnersLoading: true });
//     // //   const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//     // //   const functions = getFunctions();
//     // //   const createAccountFn = httpsCallable(functions, "createLearnerAccount");

//     // //   try {
//     // //     const batch = writeBatch(db);
//     // //     const approvedIds = new Set<string>();

//     // //     for (const l of learnersToApprove) {
//     // //       try {
//     // //         // 1. STRICT GHOST SHIELD: Reject corrupted staged data immediately
//     // //         if (
//     // //           !l.idNumber ||
//     // //           !l.fullName ||
//     // //           l.idNumber.trim() === "" ||
//     // //           l.fullName.trim() === ""
//     // //         ) {
//     // //           console.warn(
//     // //             " Skipping invalid staged learner (missing ID or Name):",
//     // //             l.id,
//     // //           );
//     // //           continue;
//     // //         }

//     // //         let profileId = l.idNumber; // Default to ID number if Auth fails
//     // //         let trueAuthUid = l.idNumber;
//     // //         let isNewUser = true;

//     // //         // 2. CHECK IF HUMAN ALREADY EXISTS
//     // //         const existingQ = query(
//     // //           collection(db, "learners"),
//     // //           where("idNumber", "==", l.idNumber),
//     // //         );
//     // //         const existingSnap = await getDocs(existingQ);

//     // //         if (!existingSnap.empty) {
//     // //           const existingData = existingSnap.docs[0].data();
//     // //           profileId = existingSnap.docs[0].id;
//     // //           trueAuthUid = existingData.authUid || profileId;
//     // //           isNewUser = false;
//     // //         }

//     // //         // 3. SECURE AUTHENTICATION CREATION
//     // //         if (isNewUser && l.email && l.email.trim() !== "") {
//     // //           try {
//     // //             const result = await createAccountFn({
//     // //               email: l.email,
//     // //               fullName: l.fullName,
//     // //               role: "learner",
//     // //               password: "TemporaryPassword123!",
//     // //             });
//     // //             const data = result.data as any;
//     // //             if (data.success && data.uid) {
//     // //               profileId = data.uid;
//     // //               trueAuthUid = data.uid;
//     // //             }
//     // //           } catch (authErr) {
//     // //             console.error(
//     // //               `Auth creation failed for ${l.email}, falling back to ID Number.`,
//     // //               authErr,
//     // //             );
//     // //           }
//     // //         }

//     // //         const targetCohortId = l.cohortId || "Unassigned";

//     // //         // 4. EXPLICIT PROFILE MAPPING
//     // //         const profileData: any = {
//     // //           id: profileId,
//     // //           authUid: trueAuthUid,
//     // //           idNumber: l.idNumber,
//     // //           fullName: l.fullName,
//     // //           firstName: l.firstName || "",
//     // //           lastName: l.lastName || "",
//     // //           email: l.email || "",
//     // //           phone: l.phone || l.mobile || "",
//     // //           mobile: l.mobile || l.phone || "",
//     // //           dateOfBirth: l.dateOfBirth || "",
//     // //           demographics: l.demographics || {},
//     // //           cohortId: targetCohortId, // UI Pointer
//     // //           updatedAt: new Date().toISOString(),
//     // //           updatedBy: USER_ID,
//     // //         };

//     // //         if (isNewUser) {
//     // //           profileData.createdAt = new Date().toISOString();
//     // //           profileData.createdBy = USER_ID;
//     // //           profileData.authStatus =
//     // //             profileId !== l.idNumber ? "active" : "pending";
//     // //         }

//     // //         // 5. EXPLICIT ENROLLMENT MAPPING (The Registration Ledger)
//     // //         const enrollmentId =
//     // //           targetCohortId !== "Unassigned"
//     // //             ? `${targetCohortId}_${profileId}`
//     // //             : `Unassigned_${profileId}`;

//     // //         const enrollmentData: any = {
//     // //           id: enrollmentId,
//     // //           learnerId: profileId,
//     // //           cohortId: targetCohortId,
//     // //           qualification: l.qualification || {},
//     // //           practicalModules: l.practicalModules || [],
//     // //           knowledgeModules: l.knowledgeModules || [],
//     // //           workExperienceModules: l.workExperienceModules || [],
//     // //           trainingStartDate: l.trainingStartDate || "",
//     // //           eisaAdmission: l.eisaAdmission || false,
//     // //           issueDate: l.issueDate || "",
//     // //           verificationCode: l.verificationCode || "",
//     // //           status: "active",
//     // //           isDraft: false,
//     // //           isArchived: false,
//     // //           approvedAt: new Date().toISOString(),
//     // //           approvedBy: USER_ID,
//     // //           createdAt: new Date().toISOString(),
//     // //           createdBy: USER_ID,
//     // //         };

//     // //         const cleanProfile = sanitizeForFirestore(profileData);
//     // //         const cleanEnrollment = sanitizeForFirestore(enrollmentData);

//     // //         // Write Profile
//     // //         batch.set(doc(db, "learners", profileId), cleanProfile, {
//     // //           merge: true,
//     // //         });

//     // //         // Write Enrollment Ledger
//     // //         const newEnrollmentRef = doc(db, "enrollments", enrollmentId);
//     // //         batch.set(newEnrollmentRef, cleanEnrollment, { merge: true });

//     // //         // Delete from Staging
//     // //         batch.delete(doc(db, "staging_learners", l.id));

//     // //         approvedIds.add(l.id);
//     // //       } catch (err) {
//     // //         console.error(
//     // //           `Failed processing staged learner ${l.idNumber}:`,
//     // //           err,
//     // //         );
//     // //       }
//     // //     }

//     // //     await batch.commit();

//     // //     set((state) => {
//     // //       state.stagingLearners = state.stagingLearners.filter(
//     // //         (l) => !approvedIds.has(l.id),
//     // //       );
//     // //       state.learnersLoading = false;
//     // //     });

//     // //     await get().fetchLearners(true);
//     // //   } catch (e) {
//     // //     console.error(e);
//     // //     set({ learnersLoading: false });
//     // //     throw new Error("Error during approval process.");
//     // //   }
//     // // },

//     inviteLearner: async (learner: DashboardLearner) => {
//       set((state) => {
//         state.learnersLoading = true;
//       });

//       try {
//         const functions = getFunctions();
//         const createAccountFn = httpsCallable(
//           functions,
//           "createLearnerAccount",
//         );

//         // 🚀 STRICT ARCHITECTURE ENFORCEMENT: The Document Key is ALWAYS the ID Number.
//         // If it's a merged enrollment string (e.g. "cohort123_9007090326089"), we pop off the ID number at the end.
//         const targetDocumentKey =
//           learner.idNumber ||
//           (learner.id?.includes("_")
//             ? learner.id.split("_").pop()
//             : learner.id);

//         if (!targetDocumentKey) {
//           throw new Error(
//             "Critical Error: Missing Learner ID Number for database mapping.",
//           );
//         }

//         const result = await createAccountFn({
//           email: learner.email || learner.demographics?.learnerEmailAddress,
//           fullName: learner.fullName,
//           role: "learner",
//           learnerId: targetDocumentKey, // Send the strict ID Number to backend
//           idNumber: targetDocumentKey,
//         });

//         const data = result.data as any;

//         if (data.success) {
//           // 🚀 FIX: Strictly target the learner's ID Number as the document key
//           const learnerRef = doc(db, "learners", targetDocumentKey);

//           await updateDoc(learnerRef, {
//             authStatus: "pending",
//             authUid: data.uid || learner.authUid,
//             invitedAt: new Date().toISOString(),
//           });

//           set((state) => {
//             const idx = state.learners.findIndex((l) => l.id === learner.id);
//             if (idx !== -1) {
//               state.learners[idx].authStatus = "pending";
//               if (data.uid) state.learners[idx].authUid = data.uid;
//             }
//             state.learnersLoading = false;
//           });
//         } else {
//           throw new Error(data.message || "Unknown error");
//         }
//       } catch (error: any) {
//         console.error(error);
//         set((state) => {
//           state.learnersLoading = false;
//         });

//         if (
//           error.message.includes("already exists") ||
//           error.message.includes("email-already-in-use")
//         ) {
//           throw new Error(
//             "This user is already registered with that email address.",
//           );
//         } else {
//           throw new Error(`Failed to invite: ${error.message}`);
//         }
//       }
//     },

//     discardStagingLearners: async (ids) => {
//       try {
//         const batch = writeBatch(db);
//         ids.forEach((id) => batch.delete(doc(db, "staging_learners", id)));
//         await batch.commit();
//         await get().fetchStagingLearners();
//       } catch (e) {
//         console.error(e);
//       }
//     },

//     settings: null,

//     fetchSettings: async () => {
//       try {
//         const docRef = doc(db, "system_settings", "global");
//         const snap = await getDoc(docRef);
//         if (snap.exists()) {
//           set({ settings: snap.data() as SystemSettings });
//         }
//       } catch (error) {
//         console.error("Error fetching system settings:", error);
//       }
//     },

//     updateSettings: async (updates: Partial<SystemSettings>) => {
//       try {
//         const docRef = doc(db, "system_settings", "global");

//         // 1. Save to Firestore
//         await setDoc(docRef, updates, { merge: true });

//         // 2. Update local state
//         set((state) => {
//           state.settings = {
//             ...(state.settings as SystemSettings),
//             ...updates,
//           };
//         });
//       } catch (error) {
//         console.error("Failed to update system settings:", error);
//         throw error;
//       }
//     },

//     // ==================== PROGRAMMES SLICE ====================
//     programmes: [],
//     programmesLoading: false,
//     programmesError: null,
//     programmesLastFetched: null,

//     fetchProgrammes: async (force = false) => {
//       const { programmesLastFetched, programmesLoading } = get();
//       if (
//         !force &&
//         programmesLastFetched &&
//         Date.now() - programmesLastFetched < 5 * 60 * 1000
//       )
//         return;
//       if (programmesLoading) return;

//       set({ programmesLoading: true, programmesError: null });
//       try {
//         const q = query(collection(db, "programmes"), orderBy("name"));
//         const snapshot = await getDocs(q);
//         const programmes = snapshot.docs.map(
//           // (doc) => ({ id: doc.id, ...doc.data() }) as ProgrammeTemplate,
//           (doc) => ({ ...doc.data(), id: doc.id }) as ProgrammeTemplate,
//         );
//         set({
//           programmes,
//           programmesLoading: false,
//           programmesLastFetched: Date.now(),
//         });
//       } catch (error) {
//         set({
//           programmesError: (error as Error).message,
//           programmesLoading: false,
//         });
//       }
//     },

//     addProgramme: async (programme) => {
//       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//       try {
//         const timestamp = now();
//         const pAudit = {
//           ...programme,
//           createdAt: timestamp,
//           createdBy: USER_ID,
//           updatedAt: timestamp,
//           updatedBy: USER_ID,
//         };
//         const docRef = await addDoc(collection(db, "programmes"), pAudit);
//         set((state) => {
//           state.programmes.push({
//             ...pAudit,
//             id: docRef.id,
//           } as ProgrammeTemplate);
//         });
//       } catch (error) {
//         throw error;
//       }
//     },

//     updateProgramme: async (id, updates) => {
//       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//       try {
//         const updatePayload = {
//           ...updates,
//           updatedAt: now(),
//           updatedBy: USER_ID,
//         };
//         await updateDoc(doc(db, "programmes", id), updatePayload);
//         set((state) => {
//           const index = state.programmes.findIndex((p) => p.id === id);
//           if (index !== -1)
//             state.programmes[index] = {
//               ...state.programmes[index],
//               ...updatePayload,
//             };
//         });
//       } catch (error) {
//         throw error;
//       }
//     },

//     archiveProgramme: async (id) => {
//       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
//       try {
//         await updateDoc(doc(db, "programmes", id), {
//           isArchived: true,
//           updatedAt: now(),
//           updatedBy: USER_ID,
//         });
//         set((state) => {
//           const index = state.programmes.findIndex((p) => p.id === id);
//           if (index !== -1) state.programmes[index].isArchived = true;
//         });
//       } catch (error) {
//         throw error;
//       }
//     },

//     // ==================== STAFF SLICE ====================
//     staff: [],
//     staffLoading: false,
//     staffError: null,

//     fetchStaff: async (force = false) => {
//       const { staff, staffLoading } = get();
//       if (!force && staff.length > 0) return;
//       if (staffLoading) return;

//       set({ staffLoading: true, staffError: null });
//       try {
//         const q = query(
//           collection(db, "users"),
//           where("role", "in", [
//             "admin",
//             "facilitator",
//             "assessor",
//             "moderator",
//             "mentor",
//             "assistant_facilitator",
//             "support_facilitator",
//             "assessor",
//           ]),
//         );
//         const snapshot = await getDocs(q);
//         const staffList = snapshot.docs.map((doc) => {
//           const data = doc.data();
//           return {
//             id: doc.id,
//             fullName: data.fullName || "Unknown Staff",
//             email: data.email,
//             role: data.role,
//             phone: data.phone,
//             createdAt: data.createdAt || new Date().toISOString(),
//             employerId: data.employerId,
//             assessorRegNumber: data.assessorRegNumber,
//             status: data.status || "active",
//           } as StaffMember;
//         });
//         set({ staff: staffList, staffLoading: false });
//       } catch (error) {
//         set({ staffError: (error as Error).message, staffLoading: false });
//       }
//     },

//     addStaff: async (newStaff) => {
//       set({ staffLoading: true, staffError: null });
//       try {
//         const functions = getFunctions();
//         const createStaffAccount = httpsCallable(
//           functions,
//           "createStaffAccount",
//         );

//         // Generate a secure temporary password for the welcome email
//         const tempPassword = `mLab${Math.floor(100000 + Math.random() * 900000)}!`;

//         const result = await createStaffAccount({
//           email: newStaff.email,
//           fullName: newStaff.fullName,
//           role: newStaff.role,
//           // 🚀 FIX 2: Prevent Mailgun form-data crashes by never sending empty strings ""
//           phone: newStaff.phone || "N/A",
//           employerId: newStaff.employerId || "N/A",
//           assessorRegNumber: newStaff.assessorRegNumber || "N/A",
//           password: tempPassword,
//         });

//         const data = result.data as any;

//         if (data.success) {
//           const createdStaff = {
//             ...newStaff,
//             id: data.uid || "temp-id-" + Date.now(),
//             createdAt: new Date().toISOString(),
//             signatureUrl: "",
//           } as StaffMember;

//           set((state) => {
//             state.staff.push(createdStaff);
//             state.staffLoading = false;
//           });
//         }
//       } catch (error: any) {
//         let errorMessage = "Failed to create account.";
//         if (error.code === "functions/permission-denied")
//           errorMessage = "You do not have permission to create staff.";
//         else if (error.code === "functions/already-exists")
//           errorMessage = "A user with this email already exists.";
//         else if (error.message) errorMessage = error.message;

//         set({ staffLoading: false, staffError: errorMessage });
//         throw new Error(errorMessage);
//       }
//     },

//     updateStaff: async (id: string, updates: Partial<StaffMember>) => {
//       try {
//         const payload = { ...updates, updatedAt: now() };
//         await updateDoc(doc(db, "users", id), payload);

//         set((state) => {
//           const index = state.staff.findIndex((s) => s.id === id);
//           if (index !== -1) {
//             state.staff[index] = { ...state.staff[index], ...payload };
//           }
//         });
//       } catch (error) {
//         console.error("Failed to update staff member", error);
//         throw error;
//       }
//     },

//     deleteStaff: async (id) => {
//       try {
//         const functions = getFunctions();
//         const deleteStaffAccount = httpsCallable(
//           functions,
//           "deleteStaffAccount",
//         );

//         // Call the secure Cloud Function
//         await deleteStaffAccount({ uid: id });

//         // Remove them from the local UI state
//         set((state) => {
//           state.staff = state.staff.filter((s) => s.id !== id);
//         });
//       } catch (error: any) {
//         console.error("Failed to delete staff member:", error);
//         throw new Error(error.message || "Failed to delete staff account.");
//       }
//     },

//     updateStaffProfile: async (uid: string, updates: any) => {
//       try {
//         await updateDoc(doc(db, "users", uid), {
//           ...updates,
//           updatedAt: now(),
//         });
//         set((state) => ({
//           user: state.user ? { ...state.user, ...updates } : null,
//         }));
//       } catch (error) {
//         throw error;
//       }
//     },

//     // THE SMART IMPORT ENGINE
//     // STRICT MVP IMPORT ENGINE (Database-Enforced)
//     importUnifiedLearners: async (file: File) => {
//       const USER_ID = getAuth().currentUser?.uid || "System";

//       // 1. GUARANTEED DATABASE CHECK: Do not trust local state, ask Firebase directly.
//       const existingIds = new Set<string>();
//       try {
//         const learnersSnap = await getDocs(collection(db, "learners"));
//         learnersSnap.forEach((docSnap) => {
//           const data = docSnap.data();
//           if (data.idNumber) {
//             existingIds.add(String(data.idNumber).trim());
//           }
//         });
//       } catch (err) {
//         console.error("Failed to fetch existing learners for validation", err);
//       }

//       const validSaqaIds = new Set<string>();
//       const validProgNames = new Set<string>();
//       try {
//         const progSnap = await getDocs(collection(db, "programmes"));
//         progSnap.forEach((docSnap) => {
//           const data = docSnap.data();
//           if (data.saqaId) validSaqaIds.add(String(data.saqaId).trim());
//           if (data.name)
//             validProgNames.add(String(data.name).toLowerCase().trim());
//         });
//       } catch (err) {
//         console.error("Failed to fetch programmes for validation", err);
//       }

//       return new Promise((resolve, reject) => {
//         Papa.parse(file, {
//           header: true,
//           skipEmptyLines: true,
//           transformHeader: (header) => header.trim(),
//           complete: async (results) => {
//             const rawData = results.data as any[];
//             const errors: string[] = [];
//             const learnersMap = new Map<string, any>();

//             if (rawData.length === 0) {
//               resolve({ success: 0, errors: ["CSV file is empty"] });
//               return;
//             }

//             rawData.forEach((row, index) => {
//               try {
//                 const getVal = (possibleKeys: string[]) => {
//                   for (const key of possibleKeys) {
//                     const normalizedTarget = key
//                       .toLowerCase()
//                       .replace(/[\s_*-]/g, "");
//                     const exactKey = Object.keys(row).find(
//                       (k) =>
//                         k.toLowerCase().replace(/[\s_*-]/g, "") ===
//                         normalizedTarget,
//                     );
//                     if (
//                       exactKey &&
//                       row[exactKey] !== undefined &&
//                       row[exactKey] !== null &&
//                       String(row[exactKey]).trim() !== ""
//                     ) {
//                       return String(row[exactKey]).trim();
//                     }
//                   }
//                   return "";
//                 };

//                 // --- DATA EXTRACTION ---
//                 const idNumber = String(
//                   getVal([
//                     "nationalid",
//                     "idnumber",
//                     "learneralternateid",
//                     "identitynumber",
//                     "id",
//                   ]),
//                 ).trim();
//                 const firstName = getVal([
//                   "learnerfirstname",
//                   "firstname",
//                   "name",
//                   "first",
//                 ]);
//                 const lastName = getVal([
//                   "learnerlastname",
//                   "lastname",
//                   "surname",
//                   "last",
//                 ]);
//                 let fullName = getVal(["fullname", "learnerfullname"]);
//                 if (!fullName && (firstName || lastName))
//                   fullName = `${firstName} ${lastName}`.trim();

//                 const saqaId = String(
//                   getVal(["qualificationid", "saqaid"]),
//                 ).trim();
//                 const progName = getVal([
//                   "programmename",
//                   "qualificationname",
//                   "qualificationtitle",
//                 ]);

//                 //  MVP LOCK 1: STRICT DUPLICATE CHECK
//                 if (idNumber && existingIds.has(idNumber)) {
//                   errors.push(
//                     `Row ${index + 2}: Skipped (Learner with ID ${idNumber} already exists in the system)`,
//                   );
//                   return; // Stops this row from entering the Staging Area
//                 }

//                 //  MVP LOCK 2: QUALIFICATION VALIDATION
//                 const isSaqaMatch = saqaId !== "" && validSaqaIds.has(saqaId);
//                 const isNameMatch =
//                   progName !== "" &&
//                   validProgNames.has(progName.toLowerCase().trim());

//                 if (!isSaqaMatch && !isNameMatch) {
//                   errors.push(
//                     `Row ${index + 2}: Skipped (Qualification "${progName || saqaId}" not found in system)`,
//                   );
//                   return; // Stops this row from entering the Staging Area
//                 }

//                 // Basic validation for required fields
//                 if (!idNumber || !fullName) {
//                   errors.push(
//                     `Row ${index + 2}: Skipped (Missing critical data: ID or Full Name)`,
//                   );
//                   return;
//                 }

//                 const issueDateStr =
//                   getVal(["statementofresultsissuedate", "issuedate"]) ||
//                   now().split("T")[0];
//                 const providerCode =
//                   getVal(["sdpcode", "providercode"]) ||
//                   import.meta.env.VITE_SDP_CODE ||
//                   "SDP070824115131";

//                 if (!learnersMap.has(idNumber)) {
//                   learnersMap.set(idNumber, {
//                     id: idNumber, // DETERMINISTIC ID ANCHOR
//                     fullName,
//                     idNumber,
//                     firstName: firstName || fullName.split(" ")[0],
//                     lastName:
//                       lastName || fullName.split(" ").slice(1).join(" "),
//                     email: getVal([
//                       "learneremailaddress",
//                       "emailaddress",
//                       "email",
//                     ]),
//                     phone: getVal([
//                       "learnercellphonenumber",
//                       "cellphonenumber",
//                       "phone",
//                       "mobile",
//                     ]),
//                     dateOfBirth: getVal([
//                       "learnerbirthdate",
//                       "dateofbirth",
//                       "dob",
//                     ]),
//                     isArchived: false,
//                     isDraft: true,
//                     qualification: {
//                       name: progName,
//                       saqaId: saqaId,
//                       credits:
//                         parseInt(getVal(["totalcredits", "credits"])) || 0,
//                       nqfLevel: parseInt(getVal(["nqflevel", "level"])) || 0,
//                       dateAssessed: "",
//                     },
//                     verificationCode:
//                       getVal(["verificationcode"]) ||
//                       generateSorId(fullName, issueDateStr, providerCode),
//                     issueDate: issueDateStr,
//                     cohortId: "", // NO FALLBACKS: Force empty string for Dormant state
//                     status: "active",
//                     createdAt: now(),
//                     createdBy: USER_ID,
//                   });
//                 }
//               } catch (err: any) {
//                 errors.push(`Row ${index + 2} Error: ${err.message}`);
//               }
//             });

//             // --- BATCH WRITE TO STAGING ---
//             try {
//               const batch = writeBatch(db);
//               let batchCount = 0;

//               learnersMap.forEach((learner) => {
//                 // DETERMINISTIC KEY: Using idNumber as the physical Document ID in staging
//                 // This guarantees no duplicates even if a file is uploaded multiple times.
//                 const docRef = doc(db, "staging_learners", learner.idNumber);
//                 batch.set(docRef, sanitizeForFirestore(learner), {
//                   merge: true,
//                 });
//                 batchCount++;
//               });

//               if (batchCount > 0) {
//                 await batch.commit();
//                 await get().fetchStagingLearners();
//               }

//               resolve({ success: batchCount, errors });
//             } catch (systemError) {
//               console.error("Batch Commit Failed:", systemError);
//               reject(systemError);
//             }
//           },
//           error: (error) => reject(error),
//         });
//       });
//     },

//     importProgrammesFromCSV: async (file: File) => {
//       return { success: 0, errors: [] } as any;
//     },

//     dropLearner: async (id, reason) => {
//       try {
//         const existingRow = get().learners.find((l) => l.id === id);
//         if (!existingRow) return;

//         const timestamp = now();
//         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
//         const enrolSnap = await getDoc(enrolRef);

//         if (enrolSnap.exists()) {
//           await updateDoc(enrolRef, {
//             status: "dropped",
//             exitReason: reason,
//             exitDate: timestamp,
//             updatedAt: timestamp,
//           });
//         } else {
//           await updateDoc(doc(db, "learners", existingRow.learnerId), {
//             status: "dropped",
//             exitReason: reason,
//             exitDate: timestamp,
//             updatedAt: timestamp,
//           });
//         }

//         set((state) => {
//           const index = state.learners.findIndex((l) => l.id === id);
//           if (index !== -1) {
//             state.learners[index].status = "dropped";
//             state.learners[index].exitReason = reason;
//             state.learners[index].exitDate = timestamp;
//           }
//         });
//       } catch (error) {
//         console.error("Failed to drop learner", error);
//         throw error;
//       }
//     },

//     // FIXED: GHOST SPLIT PREVENTION
//     // Correctly routes the update data to the correct profile and enrollment docs
//     updateLearnerPlacement: async (enrollmentId, employerId, mentorId) => {
//       try {
//         const existingLearner = get().learners.find(
//           (l) => l.enrollmentId === enrollmentId || l.id === enrollmentId,
//         );

//         if (!existingLearner) {
//           throw new Error(
//             "Cannot place learner: Enrollment record not found in local state.",
//           );
//         }

//         const actualLearnerId = existingLearner.learnerId || existingLearner.id;
//         const actualEnrollmentId =
//           existingLearner.enrollmentId || existingLearner.id;

//         const payload = {
//           employerId,
//           mentorId,
//           placementDate: now(),
//           updatedAt: now(),
//         };

//         const batch = writeBatch(db);

//         batch.set(doc(db, "enrollments", actualEnrollmentId), payload, {
//           merge: true,
//         });
//         batch.set(doc(db, "learners", actualLearnerId), payload, {
//           merge: true,
//         });

//         const q = query(
//           collection(db, "learner_submissions"),
//           where("learnerId", "==", actualLearnerId),
//           where("moduleType", "in", ["workplace", "qcto_workplace"]),
//         );
//         const submissionSnap = await getDocs(q);

//         if (!submissionSnap.empty) {
//           submissionSnap.forEach((docSnap) => {
//             batch.update(docSnap.ref, {
//               employerId: employerId,
//               mentorId: mentorId,
//               updatedAt: now(),
//             });
//           });
//         }

//         await batch.commit();

//         await get().fetchLearners(true);
//         if (get().fetchSubmissions) await get().fetchSubmissions();
//       } catch (error: any) {
//         console.error("Failed to update placement in Firebase:", error);
//         throw error;
//       }
//     },

//     leaveRequests: [],
//     isFetchingLeaves: false,

//     fetchFacilitatorLeaveRequests: async (facilitatorId: string) => {
//       set({ isFetchingLeaves: true });
//       try {
//         // Find all cohorts this facilitator manages
//         const cohortQuery = query(
//           collection(db, "cohorts"),
//           where("facilitatorId", "==", facilitatorId),
//         );
//         const cohortSnapshot = await getDocs(cohortQuery);
//         const cohortIds = cohortSnapshot.docs.map((doc) => doc.id);

//         if (cohortIds.length === 0) {
//           set({ leaveRequests: [], isFetchingLeaves: false });
//           return;
//         }

//         // Fetch leave requests safely
//         let requests: any[] = [];
//         const chunks = [];
//         for (let i = 0; i < cohortIds.length; i += 30) {
//           chunks.push(cohortIds.slice(i, i + 30));
//         }

//         for (const chunk of chunks) {
//           const q = query(
//             collection(db, "leave_requests"),
//             where("cohortId", "in", chunk),
//           );
//           const snapshot = await getDocs(q);
//           snapshot.docs.forEach((doc) => {
//             requests.push({ id: doc.id, ...(doc.data() as any) });
//           });
//         }

//         // Fetch Learner Names (NoSQL Join)
//         const uniqueLearnerIds = [
//           ...new Set(requests.map((r) => r.learnerId).filter(Boolean)),
//         ];

//         if (uniqueLearnerIds.length > 0) {
//           const learnerPromises = uniqueLearnerIds.map((id) =>
//             getDoc(doc(db, "learners", String(id))),
//           );
//           const learnerDocs = await Promise.all(learnerPromises);

//           const learnerMap: Record<string, string> = {};
//           learnerDocs.forEach((docSnap) => {
//             if (docSnap.exists()) {
//               const data = docSnap.data();
//               learnerMap[docSnap.id] =
//                 data.fullName ||
//                 `${data.firstName || ""} ${data.lastName || ""}`.trim() ||
//                 "Unknown Learner";
//             }
//           });

//           // Attach the names to the requests safely
//           requests = requests.map((req) => ({
//             ...req,
//             learnerName:
//               learnerMap[req.learnerId] || req.learnerName || req.learnerId,
//           }));
//         }

//         // Safely Sort (handling both Firestore Timestamps and ISO Strings)
//         requests.sort((a: any, b: any) => {
//           const timeA = a.submittedOn?.toMillis
//             ? a.submittedOn.toMillis()
//             : new Date(a.submittedOn || 0).getTime();
//           const timeB = b.submittedOn?.toMillis
//             ? b.submittedOn.toMillis()
//             : new Date(b.submittedOn || 0).getTime();
//           return timeB - timeA;
//         });

//         set({ leaveRequests: requests, isFetchingLeaves: false });
//       } catch (error) {
//         console.error("Error fetching leave requests:", error);
//         set({ isFetchingLeaves: false, leaveRequests: [] });
//       }
//     },
//     updateLeaveStatus: async (
//       requestId: string,
//       status: "Approved" | "Declined",
//       reviewerData?: { reviewedBy: string; reviewedByName: string },
//     ) => {
//       try {
//         const docRef = doc(db, "leave_requests", requestId);

//         // Build the base payload
//         const updatePayload: any = {
//           status,
//           updatedAt: new Date(),
//         };

//         // Inject the exact audit trail if provided
//         if (reviewerData) {
//           updatePayload.reviewedBy = reviewerData.reviewedBy;
//           updatePayload.reviewedByName = reviewerData.reviewedByName;
//           updatePayload.reviewedAt = new Date();
//         }

//         await updateDoc(docRef, updatePayload);

//         // update the UI with the new status AND reviewer details
//         set((state) => ({
//           leaveRequests: state.leaveRequests.map((req) =>
//             req.id === requestId ? { ...req, ...updatePayload } : req,
//           ),
//         }));
//       } catch (error) {
//         console.error("Error updating leave request:", error);
//         throw error;
//       }
//     },
//   })),
// );

// // // src/store/useStore.ts

// // import { create } from "zustand";
// // import { immer } from "zustand/middleware/immer";
// // import { db } from "../lib/firebase";
// // import { getFunctions, httpsCallable } from "firebase/functions";
// // import {
// //   collection,
// //   doc,
// //   getDocs,
// //   addDoc,
// //   updateDoc,
// //   deleteDoc,
// //   query,
// //   orderBy,
// //   where,
// //   writeBatch,
// //   getDoc,
// //   setDoc,
// //   arrayUnion,
// // } from "firebase/firestore";
// // import Papa from "papaparse";
// // import type {
// //   DashboardLearner,
// //   ProgrammeTemplate,
// //   Employer,
// //   SystemSettings,
// // } from "../types";
// // import type { UserProfile } from "../types/auth.types";
// // import { getAuth } from "firebase/auth";
// // import {
// //   createCohortSlice,
// //   type CohortSlice,
// // } from "./slices/cohortSlice.ts/cohortSlice";
// // import { generateSorId } from "../pages/utils/validation";

// // const now = () => new Date().toISOString();

// // export interface EnrollmentRecord {
// //   cohortId: string;
// //   programmeId: string;
// //   status: "active" | "dropped" | "completed";
// //   dateAssigned: string;
// //   exitDate?: string | null;
// //   exitReason?: string;
// // }

// // export interface StaffMember {
// //   id: string;
// //   fullName: string;
// //   email: string;
// //   role: "admin" | "facilitator" | "assessor" | "moderator" | "mentor";
// //   phone?: string;
// //   authUid: string;
// //   assessorRegNumber?: string;
// //   employerId?: string;
// //   status?: "active" | "archived";
// //   createdAt?: string;
// //   updatedAt?: string;
// // }

// // export interface AttendanceRecord {
// //   id?: string;
// //   cohortId: string;
// //   date: string;
// //   facilitatorId: string;
// //   presentLearners: string[];
// //   notes?: string;
// // }

// // const PROFILE_KEYS = [
// //   "fullName",
// //   "firstName",
// //   "lastName",
// //   "idNumber",
// //   "dateOfBirth",
// //   "email",
// //   "phone",
// //   "mobile",
// //   "profilePhotoUrl",
// //   "profileCompleted",
// //   "authUid",
// //   "uid",
// //   "authStatus",
// //   "demographics",
// // ];

// // // Helper to scrub undefined values before Firestore writes
// // const sanitizeForFirestore = (obj: any): any => {
// //   if (obj === undefined) return "";
// //   if (obj === null) return null;
// //   if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
// //   if (typeof obj === "object") {
// //     const cleaned: any = {};
// //     for (const key in obj) {
// //       cleaned[key] =
// //         obj[key] === undefined ? "" : sanitizeForFirestore(obj[key]);
// //     }
// //     return cleaned;
// //   }
// //   return obj;
// // };

// // interface StoreState extends CohortSlice {
// //   user: UserProfile | null;
// //   loading: boolean;
// //   setUser: (user: UserProfile | null) => void;
// //   setLoading: (loading: boolean) => void;
// //   refreshUser: () => Promise<void>;

// //   // --- LEARNERS SLICE ---
// //   learners: DashboardLearner[];
// //   stagingLearners: DashboardLearner[];
// //   learnersLoading: boolean;
// //   learnersError: string | null;
// //   learnersLastFetched: number | null;

// //   clearUser: () => void;

// //   fetchLearners: (force?: boolean) => Promise<void>;
// //   fetchStagingLearners: () => Promise<void>;

// //   approveStagingLearners: (learners: DashboardLearner[]) => Promise<void>;
// //   inviteLearner: (learner: DashboardLearner) => Promise<void>;
// //   discardStagingLearners: (ids: string[]) => Promise<void>;

// //   settings: SystemSettings | null;
// //   fetchSettings: () => Promise<void>;

// //   addLearner: (
// //     learner: Omit<
// //       DashboardLearner,
// //       | "id"
// //       | "learnerId"
// //       | "enrollmentId"
// //       | "createdAt"
// //       | "createdBy"
// //       | "updatedAt"
// //       | "updatedBy"
// //     >,
// //   ) => Promise<void>;
// //   updateLearner: (
// //     id: string,
// //     updates: Partial<DashboardLearner>,
// //   ) => Promise<void>;
// //   archiveLearner: (id: string) => Promise<void>;
// //   deleteLearnerPermanent: (
// //     id: string,
// //     audit: { reason: string; adminId: string; adminName: string },
// //   ) => Promise<void>;
// //   restoreLearner: (id: string) => Promise<void>;
// //   dropLearner: (id: string, reason: string) => Promise<void>;
// //   archiveCohort: (year: string) => Promise<{ count: number }>;

// //   // RELATIONAL ACTIONS
// //   enrollLearnerInCohort: (
// //     learnerId: string,
// //     cohortId: string,
// //     programmeId: string,
// //   ) => Promise<void>;
// //   dropLearnerFromCohort: (
// //     learnerId: string,
// //     cohortId: string,
// //     reason: string,
// //   ) => Promise<void>;

// //   // --- PROGRAMMES SLICE ---
// //   programmes: ProgrammeTemplate[];
// //   programmesLoading: boolean;
// //   programmesError: string | null;
// //   programmesLastFetched: number | null;
// //   fetchProgrammes: (force?: boolean) => Promise<void>;
// //   addProgramme: (
// //     programme: Omit<
// //       ProgrammeTemplate,
// //       "id" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy"
// //     >,
// //   ) => Promise<void>;
// //   updateProgramme: (
// //     id: string,
// //     updates: Partial<ProgrammeTemplate>,
// //   ) => Promise<void>;
// //   archiveProgramme: (id: string) => Promise<void>;

// //   // --- STAFF SLICE ---
// //   staff: StaffMember[];
// //   staffLoading: boolean;
// //   staffError: string | null;
// //   fetchStaff: (force?: boolean) => Promise<void>;
// //   addStaff: (staff: Omit<StaffMember, "id" | "createdAt">) => Promise<void>;
// //   updateStaff: (id: string, updates: Partial<StaffMember>) => Promise<void>;
// //   deleteStaff: (id: string) => Promise<void>;
// //   updateStaffProfile: (uid: string, updates: any) => Promise<void>;

// //   // --- BULK IMPORT ACTIONS ---
// //   importUnifiedLearners: (
// //     file: File,
// //   ) => Promise<{ success: number; errors: string[] }>;
// //   importProgrammesFromCSV: (
// //     file: File,
// //   ) => Promise<{ success: number; errors: string[] }>;

// //   assignAssessmentToLearner: (
// //     assessmentTemplate: any,
// //     learner: DashboardLearner,
// //   ) => Promise<string>;

// //   employers: Employer[];
// //   fetchEmployers: () => Promise<void>;

// //   updateLearnerPlacement: (
// //     enrollmentId: string,
// //     employerId: string,
// //     mentorId: string,
// //   ) => Promise<void>;

// //   // --- WORKPLACE MENTOR DATA ---
// //   assessments: any[];
// //   submissions: any[];
// //   enrollments: any[];
// //   fetchAssessments: () => Promise<void>;
// //   fetchSubmissions: () => Promise<void>;
// //   fetchEnrollments: () => Promise<void>;

// //   // AD-HOC CERTIFICATE STUDIO HISTORY
// //   adHocCertificates: any[];
// //   fetchAdHocCertificates: (force?: boolean) => Promise<void>;

// //   certificateGroups: any[];
// //   fetchCertificateGroups: (force?: boolean) => Promise<void>;
// //   createCertificateGroup: (name: string) => Promise<void>;

// //   renameCertificateGroup: (id: string, newName: string) => Promise<void>;
// // }

// // export const useStore = create<StoreState>()(
// //   immer((set, get, api) => ({
// //     ...createCohortSlice(set, get, api),

// //     user: null,
// //     loading: true,
// //     setUser: (user) => set({ user }),
// //     setLoading: (loading) => set({ loading }),

// //     clearUser: () => set({ user: null }),

// //     refreshUser: async () => {
// //       const currentUser = get().user;
// //       if (!currentUser?.uid) return;
// //       try {
// //         const userDoc = await getDoc(doc(db, "users", currentUser.uid));
// //         if (userDoc.exists()) {
// //           const data = userDoc.data();
// //           const updatedProfile: UserProfile = {
// //             ...currentUser,
// //             fullName: data.fullName || currentUser.fullName,
// //             role: data.role || currentUser.role,
// //             profileCompleted: data.profileCompleted === true,
// //           };
// //           set({ user: updatedProfile });
// //         }
// //       } catch (error) {
// //         console.error("Store: Failed to refresh user data", error);
// //       }
// //     },

// //     // AD-HOC CERTIFICATE STUDIO HISTORY FETCH
// //     adHocCertificates: [],
// //     fetchAdHocCertificates: async (force = false) => {
// //       const { adHocCertificates } = get();
// //       if (!force && adHocCertificates.length > 0) return;

// //       try {
// //         const q = query(
// //           collection(db, "ad_hoc_certificates"),
// //           orderBy("createdAt", "desc"),
// //         );
// //         const snap = await getDocs(q);
// //         const history = snap.docs.map((doc) => ({
// //           id: doc.id,
// //           ...doc.data(),
// //         }));
// //         set({ adHocCertificates: history });
// //       } catch (error) {
// //         console.error("Failed to load ad-hoc certificates:", error);
// //       }
// //     },
// //     certificateGroups: [],
// //     fetchCertificateGroups: async (force = false) => {
// //       const { certificateGroups } = get();
// //       if (!force && certificateGroups.length > 0) return;

// //       try {
// //         const q = query(
// //           collection(db, "certificate_groups"),
// //           orderBy("createdAt", "desc"),
// //         );
// //         const snap = await getDocs(q);
// //         set({
// //           certificateGroups: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
// //         });
// //       } catch (error) {
// //         console.error("Group Fetch Error:", error);
// //       }
// //     },
// //     createCertificateGroup: async (name: string) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         await addDoc(collection(db, "certificate_groups"), {
// //           name,
// //           createdBy: USER_ID,
// //           createdAt: new Date().toISOString(),
// //         });
// //         await get().fetchCertificateGroups(true);
// //       } catch (error) {
// //         console.error("Failed to create folder", error);
// //         throw error;
// //       }
// //     },
// //     renameCertificateGroup: async (id: string, newName: string) => {
// //       try {
// //         await updateDoc(doc(db, "certificate_groups", id), {
// //           name: newName,
// //           updatedAt: new Date().toISOString(),
// //         });
// //         await get().fetchCertificateGroups(true);
// //       } catch (error) {
// //         console.error("Failed to rename folder", error);
// //         throw error;
// //       }
// //     },

// //     // --- MENTOR DATA FETCHERS ---
// //     assessments: [],
// //     submissions: [],
// //     enrollments: [],

// //     fetchAssessments: async () => {
// //       try {
// //         const snap = await getDocs(collection(db, "assessments"));
// //         set({ assessments: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
// //       } catch (e) {
// //         console.error(e);
// //       }
// //     },

// //     fetchSubmissions: async () => {
// //       try {
// //         const snap = await getDocs(collection(db, "learner_submissions"));
// //         set({ submissions: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
// //       } catch (e) {
// //         console.error(e);
// //       }
// //     },

// //     fetchEnrollments: async () => {
// //       try {
// //         const snap = await getDocs(collection(db, "enrollments"));
// //         set({ enrollments: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
// //       } catch (e) {
// //         console.error(e);
// //       }
// //     },

// //     // ==================== EMPLOYERS SLICE ====================
// //     employers: [],
// //     fetchEmployers: async () => {
// //       try {
// //         const querySnapshot = await getDocs(collection(db, "employers"));
// //         const employersData = querySnapshot.docs.map((doc) => ({
// //           id: doc.id,
// //           ...doc.data(),
// //         })) as Employer[];

// //         employersData.sort((a, b) => a.name.localeCompare(b.name));
// //         set({ employers: employersData });
// //       } catch (error) {
// //         console.error("Error fetching employers:", error);
// //       }
// //     },

// //     // ==================== LEARNERS SLICE ====================
// //     learners: [],
// //     learnersLoading: false,
// //     learnersError: null,
// //     learnersLastFetched: null,

// //     fetchLearners: async (force = false) => {
// //       const { learnersLastFetched, learnersLoading } = get();

// //       if (
// //         !force &&
// //         learnersLastFetched &&
// //         Date.now() - learnersLastFetched < 5 * 60 * 1000
// //       )
// //         return;
// //       if (learnersLoading) return;

// //       set({ learnersLoading: true, learnersError: null });
// //       try {
// //         const profilesSnap = await getDocs(query(collection(db, "learners")));
// //         const profilesMap = new Map<string, any>();

// //         profilesSnap.docs.forEach((doc) => {
// //           profilesMap.set(doc.id, { id: doc.id, ...doc.data() });
// //         });

// //         const enrollmentsSnap = await getDocs(
// //           query(collection(db, "enrollments")),
// //         );
// //         const combinedLearners: DashboardLearner[] = [];
// //         const usedProfileIds = new Set<string>();

// //         enrollmentsSnap.docs.forEach((docSnap) => {
// //           const enrollment = docSnap.data();
// //           const profile = profilesMap.get(enrollment.learnerId);

// //           // GHOST SHIELD: We now strictly enforce that the profile MUST have a valid name or ID
// //           if (profile && (profile.fullName || profile.idNumber)) {
// //             usedProfileIds.add(profile.id);
// //             combinedLearners.push({
// //               ...profile,
// //               ...enrollment,
// //               id: docSnap.id,
// //               enrollmentId: docSnap.id,
// //               learnerId: profile.id,
// //             } as DashboardLearner);
// //           } else if (!profile) {
// //             console.warn(
// //               `Orphaned Enrollment ignored: ${docSnap.id} pointing to missing profile ${enrollment.learnerId}`,
// //             );
// //           }
// //         });

// //         profilesMap.forEach((profile, profileId) => {
// //           if (
// //             !usedProfileIds.has(profileId) &&
// //             profile.cohortId &&
// //             (profile.fullName || profile.idNumber)
// //           ) {
// //             combinedLearners.push({
// //               ...profile,
// //               id: profileId,
// //               enrollmentId: profileId,
// //               learnerId: profileId,
// //             } as DashboardLearner);
// //           }
// //         });

// //         combinedLearners.sort((a, b) => {
// //           const nameA = String(a.fullName || "");
// //           const nameB = String(b.fullName || "");
// //           return nameA.localeCompare(nameB);
// //         });

// //         set({
// //           learners: combinedLearners,
// //           learnersLoading: false,
// //           learnersLastFetched: Date.now(),
// //         });
// //       } catch (error) {
// //         console.error("Fetch error:", error);
// //         set({
// //           learnersError: (error as Error).message,
// //           learnersLoading: false,
// //         });
// //       }
// //     },

// //     addLearner: async (payload) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         const timestamp = now();
// //         const profileData: any = {};
// //         const enrollmentData: any = {};

// //         Object.keys(payload).forEach((key) => {
// //           if (PROFILE_KEYS.includes(key))
// //             profileData[key] = (payload as any)[key];
// //           else enrollmentData[key] = (payload as any)[key];
// //         });

// //         profileData.createdAt = timestamp;
// //         profileData.createdBy = USER_ID;

// //         enrollmentData.createdAt = timestamp;
// //         enrollmentData.createdBy = USER_ID;
// //         enrollmentData.isDraft = false;
// //         enrollmentData.isArchived = false;
// //         enrollmentData.status = "in-progress";

// //         if (!enrollmentData.verificationCode) {
// //           const issueDate = enrollmentData.issueDate || timestamp.split("T")[0];
// //           const name = profileData.fullName || "Unknown Learner";
// //           const providerCode =
// //             import.meta.env.VITE_SDP_CODE || "SDP070824115131";

// //           enrollmentData.verificationCode = generateSorId(
// //             name,
// //             issueDate,
// //             providerCode,
// //           );
// //           enrollmentData.issueDate = issueDate;
// //         }

// //         let finalLearnerId = "";

// //         const q = query(
// //           collection(db, "learners"),
// //           where("idNumber", "==", profileData.idNumber),
// //         );
// //         const existingSnap = await getDocs(q);

// //         if (!existingSnap.empty) {
// //           finalLearnerId = existingSnap.docs[0].id;
// //           await updateDoc(doc(db, "learners", finalLearnerId), {
// //             ...profileData,
// //             updatedAt: timestamp,
// //           });
// //         } else {
// //           const newProfileRef = await addDoc(
// //             collection(db, "learners"),
// //             profileData,
// //           );
// //           finalLearnerId = newProfileRef.id;
// //         }

// //         enrollmentData.learnerId = finalLearnerId;
// //         const newEnrollmentRef = await addDoc(
// //           collection(db, "enrollments"),
// //           enrollmentData,
// //         );

// //         set((state) => {
// //           state.learners.push({
// //             ...profileData,
// //             ...enrollmentData,
// //             id: newEnrollmentRef.id,
// //             enrollmentId: newEnrollmentRef.id,
// //             learnerId: finalLearnerId,
// //           } as DashboardLearner);
// //         });
// //       } catch (error) {
// //         console.error("Failed to add learner", error);
// //         throw error;
// //       }
// //     },

// //     updateLearner: async (id, updates) => {
// //       const CURRENT_USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         const existingRow = get().learners.find((l) => l.id === id);

// //         const learnerId = existingRow?.learnerId || id;
// //         const enrollmentId = existingRow?.enrollmentId || null;

// //         const profileUpdates: any = {
// //           updatedAt: now(),
// //           updatedBy: CURRENT_USER_ID,
// //         };
// //         const enrollmentUpdates: any = {
// //           updatedAt: now(),
// //           updatedBy: CURRENT_USER_ID,
// //         };
// //         let hasProfileUpdate = false;
// //         let hasEnrollmentUpdate = false;

// //         Object.keys(updates).forEach((key) => {
// //           if (PROFILE_KEYS.includes(key)) {
// //             profileUpdates[key] = (updates as any)[key];
// //             hasProfileUpdate = true;
// //           } else {
// //             enrollmentUpdates[key] = (updates as any)[key];
// //             hasEnrollmentUpdate = true;
// //           }
// //         });

// //         const batch = writeBatch(db);

// //         if (hasProfileUpdate && learnerId) {
// //           batch.set(doc(db, "learners", learnerId), profileUpdates, {
// //             merge: true,
// //           });
// //         }

// //         if (hasEnrollmentUpdate) {
// //           if (enrollmentId) {
// //             batch.set(doc(db, "enrollments", enrollmentId), enrollmentUpdates, {
// //               merge: true,
// //             });
// //           } else {
// //             batch.set(doc(db, "learners", learnerId), enrollmentUpdates, {
// //               merge: true,
// //             });
// //           }
// //         }

// //         await batch.commit();

// //         set((state) => {
// //           const index = state.learners.findIndex((l) => l.id === id);
// //           if (index !== -1) {
// //             state.learners[index] = { ...state.learners[index], ...updates };
// //           }
// //           if (state.user && state.user.uid === learnerId) {
// //             state.user = { ...state.user, ...updates };
// //           }
// //         });
// //       } catch (error) {
// //         console.error("Failed to update learner", error);
// //         throw error;
// //       }
// //     },

// //     enrollLearnerInCohort: async (
// //       learnerId: string,
// //       cohortId: string,
// //       programmeId: string,
// //     ) => {
// //       try {
// //         const newEnrollment: EnrollmentRecord = {
// //           cohortId,
// //           programmeId,
// //           status: "active",
// //           dateAssigned: now(),
// //         };

// //         const learnerRef = doc(db, "learners", learnerId);
// //         const learnerSnap = await getDoc(learnerRef);

// //         if (learnerSnap.exists()) {
// //           const data = learnerSnap.data();
// //           const history = data.enrollmentHistory || [];

// //           const filteredHistory = history.filter(
// //             (h: any) => h.cohortId !== cohortId,
// //           );
// //           filteredHistory.push(newEnrollment);

// //           await updateDoc(learnerRef, {
// //             enrollmentHistory: filteredHistory,
// //             cohortId: cohortId,
// //             updatedAt: now(),
// //           });
// //         }

// //         const cohortRef = doc(db, "cohorts", cohortId);
// //         await updateDoc(cohortRef, {
// //           learnerIds: arrayUnion(learnerId),
// //         });

// //         await get().fetchLearners(true);
// //         if ((get() as any).fetchCohorts) {
// //           await (get() as any).fetchCohorts();
// //         }
// //       } catch (error) {
// //         console.error("Error enrolling learner:", error);
// //         throw error;
// //       }
// //     },

// //     dropLearnerFromCohort: async (
// //       learnerId: string,
// //       cohortId: string,
// //       reason: string,
// //     ) => {
// //       try {
// //         const learnerRef = doc(db, "learners", learnerId);
// //         const learnerSnap = await getDoc(learnerRef);

// //         if (learnerSnap.exists()) {
// //           const data = learnerSnap.data();
// //           const history = data.enrollmentHistory || [];

// //           const updatedHistory = history.map((h: any) => {
// //             if (h.cohortId === cohortId) {
// //               return {
// //                 ...h,
// //                 status: "dropped",
// //                 exitDate: now(),
// //                 exitReason: reason,
// //               };
// //             }
// //             return h;
// //           });

// //           await updateDoc(learnerRef, {
// //             enrollmentHistory: updatedHistory,
// //             status: "dropped",
// //             updatedAt: now(),
// //           });

// //           await get().fetchLearners(true);
// //         }
// //       } catch (error) {
// //         console.error("Error dropping learner from cohort:", error);
// //         throw error;
// //       }
// //     },

// //     assignAssessmentToLearner: async (assessmentTemplate, learner) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         const timestamp = now();
// //         const targetCohortId = learner.cohortId || "Unassigned";
// //         const targetHumanId = learner.learnerId || learner.id;

// //         const submissionData: any = {
// //           assessmentId: assessmentTemplate.id,
// //           title: assessmentTemplate.title,
// //           type: assessmentTemplate.type,
// //           moduleType: assessmentTemplate.moduleType || "knowledge",
// //           moduleNumber: assessmentTemplate.moduleNumber || "",
// //           learnerId: targetHumanId,
// //           enrollmentId: learner.enrollmentId || learner.id,
// //           cohortId: targetCohortId,
// //           qualificationName: learner.qualification?.name || "",
// //           status: "not_started",
// //           assignedAt: timestamp,
// //           marks: 0,
// //           totalMarks: assessmentTemplate.totalMarks || 0,
// //           createdAt: timestamp,
// //           createdBy: USER_ID,
// //         };

// //         if (
// //           assessmentTemplate.moduleType === "workplace" ||
// //           assessmentTemplate.moduleType === "qcto_workplace"
// //         ) {
// //           if (learner.mentorId) submissionData.mentorId = learner.mentorId;
// //           if (learner.employerId)
// //             submissionData.employerId = learner.employerId;
// //         }

// //         const customId = `${targetCohortId}_${targetHumanId}_${assessmentTemplate.id}`;

// //         await setDoc(doc(db, "learner_submissions", customId), submissionData, {
// //           merge: true,
// //         });

// //         return customId;
// //       } catch (error) {
// //         console.error("Assignment error:", error);
// //         throw error;
// //       }
// //     },

// //     archiveLearner: async (id: string) => {
// //       try {
// //         const existingRow = get().learners.find((l) => l.id === id);
// //         if (!existingRow) return;

// //         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
// //         const enrolSnap = await getDoc(enrolRef);

// //         if (enrolSnap.exists()) {
// //           await updateDoc(enrolRef, { isArchived: true, updatedAt: now() });
// //         } else {
// //           await updateDoc(doc(db, "learners", existingRow.learnerId), {
// //             isArchived: true,
// //             updatedAt: now(),
// //           });
// //         }

// //         set((state) => {
// //           const idx = state.learners.findIndex((l) => l.id === id);
// //           if (idx !== -1) state.learners[idx].isArchived = true;
// //         });
// //       } catch (error) {
// //         console.error(error);
// //       }
// //     },

// //     deleteLearnerPermanent: async (id, audit) => {
// //       try {
// //         const existingRow = get().learners.find((l) => l.id === id);
// //         if (!existingRow)
// //           throw new Error("Learner record not found in local state.");

// //         const batch = writeBatch(db);
// //         const timestamp = new Date().toISOString();

// //         const auditRef = doc(collection(db, "audit_logs"));
// //         batch.set(auditRef, {
// //           action: "PERMANENT_DELETE",
// //           entityType: "LEARNER_ENROLLMENT",
// //           entityId: id,
// //           learnerName: existingRow.fullName,
// //           idNumber: existingRow.idNumber,
// //           cohortId: existingRow.cohortId,
// //           reason: audit.reason,
// //           deletedBy: audit.adminId,
// //           deletedByName: audit.adminName,
// //           deletedAt: timestamp,
// //           dataSnapshot: existingRow,
// //         });

// //         const enrolId = existingRow.enrollmentId || id;
// //         batch.delete(doc(db, "enrollments", enrolId));

// //         const humanId = existingRow.learnerId || id;
// //         batch.delete(doc(db, "learners", humanId));

// //         const subQ = query(
// //           collection(db, "learner_submissions"),
// //           where("enrollmentId", "==", enrolId),
// //         );
// //         const subSnap = await getDocs(subQ);
// //         subSnap.forEach((subDoc) => {
// //           batch.delete(subDoc.ref);
// //         });

// //         await batch.commit();

// //         set((state) => {
// //           state.learners = state.learners.filter((l) => l.id !== id);
// //         });
// //       } catch (error) {
// //         console.error("Failed to permanently delete learner:", error);
// //         throw error;
// //       }
// //     },

// //     restoreLearner: async (id: string) => {
// //       try {
// //         const existingRow = get().learners.find((l) => l.id === id);
// //         if (!existingRow) return;

// //         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
// //         const enrolSnap = await getDoc(enrolRef);

// //         if (enrolSnap.exists()) {
// //           await updateDoc(enrolRef, { isArchived: false, updatedAt: now() });
// //         } else {
// //           await updateDoc(doc(db, "learners", existingRow.learnerId), {
// //             isArchived: false,
// //             updatedAt: now(),
// //           });
// //         }

// //         set((state) => {
// //           const idx = state.learners.findIndex((l) => l.id === id);
// //           if (idx !== -1) state.learners[idx].isArchived = false;
// //         });
// //       } catch (error) {
// //         console.error(error);
// //       }
// //     },

// //     archiveCohort: async (year: string) => {
// //       const { learners } = get();
// //       const batch = writeBatch(db);
// //       let count = 0;

// //       for (const l of learners) {
// //         const learnerYear = l.trainingStartDate
// //           ? l.trainingStartDate.substring(0, 4)
// //           : "";
// //         if (learnerYear === year && !l.isArchived) {
// //           const enrolRef = doc(db, "enrollments", l.enrollmentId);
// //           const enrolSnap = await getDoc(enrolRef);
// //           if (enrolSnap.exists()) {
// //             batch.update(enrolRef, { isArchived: true, updatedAt: now() });
// //           } else {
// //             batch.update(doc(db, "learners", l.learnerId), {
// //               isArchived: true,
// //               updatedAt: now(),
// //             });
// //           }
// //           count++;
// //         }
// //       }

// //       if (count > 0) {
// //         await batch.commit();
// //         set((state) => {
// //           state.learners.forEach((l) => {
// //             if (l.trainingStartDate?.startsWith(year)) l.isArchived = true;
// //           });
// //         });
// //         return { count };
// //       } else {
// //         return { count: 0 };
// //       }
// //     },

// //     // ==================== STAGING (DRAFTS) ====================
// //     stagingLearners: [],

// //     fetchStagingLearners: async () => {
// //       try {
// //         const q = query(
// //           collection(db, "staging_learners"),
// //           orderBy("fullName"),
// //         );
// //         const snapshot = await getDocs(q);
// //         const list = snapshot.docs.map(
// //           (doc) => ({ ...doc.data(), id: doc.id }) as DashboardLearner,
// //         );
// //         set((state) => {
// //           state.stagingLearners = list;
// //         });
// //       } catch (error) {
// //         console.error("Failed to fetch staging:", error);
// //       }
// //     },

// //     // BULLETPROOF APPROVAL LOGIC
// //     approveStagingLearners: async (learnersToApprove) => {
// //       set({ learnersLoading: true });
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       const functions = getFunctions();
// //       const createAccountFn = httpsCallable(functions, "createLearnerAccount");

// //       try {
// //         const batch = writeBatch(db);
// //         const approvedIds = new Set<string>();

// //         for (const l of learnersToApprove) {
// //           try {
// //             // 1. STRICT GHOST SHIELD: Reject corrupted staged data immediately
// //             if (
// //               !l.idNumber ||
// //               !l.fullName ||
// //               l.idNumber.trim() === "" ||
// //               l.fullName.trim() === ""
// //             ) {
// //               console.warn(
// //                 " Skipping invalid staged learner (missing ID or Name):",
// //                 l.id,
// //               );
// //               continue;
// //             }

// //             let profileId = l.idNumber; // Default to ID number if Auth fails
// //             let isNewUser = true;

// //             // 2. CHECK IF HUMAN ALREADY EXISTS
// //             const existingQ = query(
// //               collection(db, "learners"),
// //               where("idNumber", "==", l.idNumber),
// //             );
// //             const existingSnap = await getDocs(existingQ);

// //             if (!existingSnap.empty) {
// //               profileId = existingSnap.docs[0].id;
// //               isNewUser = false;
// //             }

// //             // 3. SECURE AUTHENTICATION CREATION
// //             if (isNewUser && l.email && l.email.trim() !== "") {
// //               try {
// //                 const result = await createAccountFn({
// //                   email: l.email,
// //                   fullName: l.fullName,
// //                   role: "learner",
// //                   password: "TemporaryPassword123!",
// //                 });
// //                 const data = result.data as any;
// //                 if (data.success && data.uid) {
// //                   profileId = data.uid;
// //                 }
// //               } catch (authErr) {
// //                 console.error(
// //                   `Auth creation failed for ${l.email}, falling back to ID Number.`,
// //                   authErr,
// //                 );
// //               }
// //             }

// //             // 4. EXPLICIT PROFILE MAPPING
// //             const profileData: any = {
// //               id: profileId,
// //               authUid: isNewUser
// //                 ? profileId
// //                 : existingSnap.docs[0]?.data()?.authUid || profileId,
// //               idNumber: l.idNumber,
// //               fullName: l.fullName,
// //               firstName: l.firstName || "",
// //               lastName: l.lastName || "",
// //               email: l.email || "",
// //               phone: l.phone || l.mobile || "",
// //               mobile: l.mobile || l.phone || "",
// //               dateOfBirth: l.dateOfBirth || "",
// //               demographics: l.demographics || {},
// //               updatedAt: new Date().toISOString(),
// //               updatedBy: USER_ID,
// //             };

// //             if (isNewUser) {
// //               profileData.createdAt = new Date().toISOString();
// //               profileData.createdBy = USER_ID;
// //               profileData.authStatus =
// //                 profileId !== l.idNumber ? "active" : "pending";
// //             }

// //             // 5. EXPLICIT ENROLLMENT MAPPING
// //             const enrollmentData: any = {
// //               learnerId: profileId,
// //               cohortId: l.cohortId || "Unassigned",
// //               qualification: l.qualification || {},
// //               practicalModules: l.practicalModules || [],
// //               knowledgeModules: l.knowledgeModules || [],
// //               workExperienceModules: l.workExperienceModules || [],
// //               trainingStartDate: l.trainingStartDate || "",
// //               eisaAdmission: l.eisaAdmission || false,
// //               issueDate: l.issueDate || "",
// //               verificationCode: l.verificationCode || "",
// //               status: "active",
// //               isDraft: false,
// //               isArchived: false,
// //               approvedAt: new Date().toISOString(),
// //               approvedBy: USER_ID,
// //               createdAt: new Date().toISOString(),
// //               createdBy: USER_ID,
// //             };

// //             const cleanProfile = sanitizeForFirestore(profileData);
// //             const cleanEnrollment = sanitizeForFirestore(enrollmentData);

// //             batch.set(doc(db, "learners", profileId), cleanProfile, {
// //               merge: true,
// //             });

// //             const newEnrollmentRef = doc(collection(db, "enrollments"));
// //             batch.set(newEnrollmentRef, cleanEnrollment);
// //             batch.delete(doc(db, "staging_learners", l.id));
// //             approvedIds.add(l.id);
// //           } catch (err) {
// //             console.error(
// //               `Failed processing staged learner ${l.idNumber}:`,
// //               err,
// //             );
// //           }
// //         }

// //         await batch.commit();

// //         set((state) => {
// //           state.stagingLearners = state.stagingLearners.filter(
// //             (l) => !approvedIds.has(l.id),
// //           );
// //           state.learnersLoading = false;
// //         });

// //         await get().fetchLearners(true);
// //       } catch (e) {
// //         console.error(e);
// //         set({ learnersLoading: false });
// //         throw new Error("Error during approval process.");
// //       }
// //     },

// //     inviteLearner: async (learner: DashboardLearner) => {
// //       set((state) => {
// //         state.learnersLoading = true;
// //       });

// //       try {
// //         const functions = getFunctions();
// //         const createAccountFn = httpsCallable(
// //           functions,
// //           "createLearnerAccount",
// //         );

// //         const result = await createAccountFn({
// //           email: learner.email,
// //           fullName: learner.fullName,
// //           role: "learner",
// //         });

// //         const data = result.data as any;

// //         if (data.success) {
// //           const learnerRef = doc(
// //             db,
// //             "learners",
// //             learner.learnerId || learner.id,
// //           );
// //           await updateDoc(learnerRef, {
// //             authStatus: "active",
// //             invitedAt: now(),
// //           });

// //           set((state) => {
// //             const idx = state.learners.findIndex((l) => l.id === learner.id);
// //             if (idx !== -1) state.learners[idx].authStatus = "active";
// //             state.learnersLoading = false;
// //           });
// //         } else {
// //           throw new Error(data.message || "Unknown error");
// //         }
// //       } catch (error: any) {
// //         console.error(error);
// //         set((state) => {
// //           state.learnersLoading = false;
// //         });
// //         if (error.message.includes("already exists")) {
// //           throw new Error("This user is already registered.");
// //         } else {
// //           throw new Error(`Failed to invite: ${error.message}`);
// //         }
// //       }
// //     },

// //     discardStagingLearners: async (ids) => {
// //       try {
// //         const batch = writeBatch(db);
// //         ids.forEach((id) => batch.delete(doc(db, "staging_learners", id)));
// //         await batch.commit();
// //         await get().fetchStagingLearners();
// //       } catch (e) {
// //         console.error(e);
// //       }
// //     },

// //     settings: null,

// //     fetchSettings: async () => {
// //       try {
// //         const docRef = doc(db, "system_settings", "global");
// //         const snap = await getDoc(docRef);
// //         if (snap.exists()) {
// //           set({ settings: snap.data() as SystemSettings });
// //         }
// //       } catch (error) {
// //         console.error("Error fetching system settings:", error);
// //       }
// //     },

// //     // ==================== PROGRAMMES SLICE ====================
// //     programmes: [],
// //     programmesLoading: false,
// //     programmesError: null,
// //     programmesLastFetched: null,

// //     fetchProgrammes: async (force = false) => {
// //       const { programmesLastFetched, programmesLoading } = get();
// //       if (
// //         !force &&
// //         programmesLastFetched &&
// //         Date.now() - programmesLastFetched < 5 * 60 * 1000
// //       )
// //         return;
// //       if (programmesLoading) return;

// //       set({ programmesLoading: true, programmesError: null });
// //       try {
// //         const q = query(collection(db, "programmes"), orderBy("name"));
// //         const snapshot = await getDocs(q);
// //         const programmes = snapshot.docs.map(
// //           (doc) => ({ id: doc.id, ...doc.data() }) as ProgrammeTemplate,
// //         );
// //         set({
// //           programmes,
// //           programmesLoading: false,
// //           programmesLastFetched: Date.now(),
// //         });
// //       } catch (error) {
// //         set({
// //           programmesError: (error as Error).message,
// //           programmesLoading: false,
// //         });
// //       }
// //     },

// //     addProgramme: async (programme) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         const timestamp = now();
// //         const pAudit = {
// //           ...programme,
// //           createdAt: timestamp,
// //           createdBy: USER_ID,
// //           updatedAt: timestamp,
// //           updatedBy: USER_ID,
// //         };
// //         const docRef = await addDoc(collection(db, "programmes"), pAudit);
// //         set((state) => {
// //           state.programmes.push({
// //             ...pAudit,
// //             id: docRef.id,
// //           } as ProgrammeTemplate);
// //         });
// //       } catch (error) {
// //         throw error;
// //       }
// //     },

// //     updateProgramme: async (id, updates) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         const updatePayload = {
// //           ...updates,
// //           updatedAt: now(),
// //           updatedBy: USER_ID,
// //         };
// //         await updateDoc(doc(db, "programmes", id), updatePayload);
// //         set((state) => {
// //           const index = state.programmes.findIndex((p) => p.id === id);
// //           if (index !== -1)
// //             state.programmes[index] = {
// //               ...state.programmes[index],
// //               ...updatePayload,
// //             };
// //         });
// //       } catch (error) {
// //         throw error;
// //       }
// //     },

// //     archiveProgramme: async (id) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";
// //       try {
// //         await updateDoc(doc(db, "programmes", id), {
// //           isArchived: true,
// //           updatedAt: now(),
// //           updatedBy: USER_ID,
// //         });
// //         set((state) => {
// //           const index = state.programmes.findIndex((p) => p.id === id);
// //           if (index !== -1) state.programmes[index].isArchived = true;
// //         });
// //       } catch (error) {
// //         throw error;
// //       }
// //     },

// //     // ==================== STAFF SLICE ====================
// //     staff: [],
// //     staffLoading: false,
// //     staffError: null,

// //     fetchStaff: async (force = false) => {
// //       const { staff, staffLoading } = get();
// //       if (!force && staff.length > 0) return;
// //       if (staffLoading) return;

// //       set({ staffLoading: true, staffError: null });
// //       try {
// //         const q = query(
// //           collection(db, "users"),
// //           where("role", "in", [
// //             "admin",
// //             "facilitator",
// //             "assessor",
// //             "moderator",
// //             "mentor",
// //           ]),
// //         );
// //         const snapshot = await getDocs(q);
// //         const staffList = snapshot.docs.map((doc) => {
// //           const data = doc.data();
// //           return {
// //             id: doc.id,
// //             fullName: data.fullName || "Unknown Staff",
// //             email: data.email,
// //             role: data.role,
// //             phone: data.phone,
// //             createdAt: data.createdAt || new Date().toISOString(),
// //             employerId: data.employerId,
// //             assessorRegNumber: data.assessorRegNumber,
// //             status: data.status || "active",
// //           } as StaffMember;
// //         });
// //         set({ staff: staffList, staffLoading: false });
// //       } catch (error) {
// //         set({ staffError: (error as Error).message, staffLoading: false });
// //       }
// //     },

// //     addStaff: async (newStaff) => {
// //       set({ staffLoading: true, staffError: null });
// //       try {
// //         const functions = getFunctions();
// //         const createStaffAccount = httpsCallable(
// //           functions,
// //           "createStaffAccount",
// //         );

// //         const result = await createStaffAccount({
// //           email: newStaff.email,
// //           fullName: newStaff.fullName,
// //           role: newStaff.role,
// //           phone: newStaff.phone || "",
// //           employerId: newStaff.employerId || "",
// //           assessorRegNumber: newStaff.assessorRegNumber || "",
// //         });

// //         const data = result.data as any;

// //         if (data.success) {
// //           const createdStaff = {
// //             ...newStaff,
// //             id: data.uid || "temp-id-" + Date.now(),
// //             createdAt: new Date().toISOString(),
// //             signatureUrl: "",
// //           } as StaffMember;

// //           set((state) => {
// //             state.staff.push(createdStaff);
// //             state.staffLoading = false;
// //           });
// //         }
// //       } catch (error: any) {
// //         let errorMessage = "Failed to create account.";
// //         if (error.code === "functions/permission-denied")
// //           errorMessage = "You do not have permission to create staff.";
// //         else if (error.code === "functions/already-exists")
// //           errorMessage = "A user with this email already exists.";
// //         else if (error.message) errorMessage = error.message;

// //         set({ staffLoading: false, staffError: errorMessage });
// //         throw new Error(errorMessage);
// //       }
// //     },

// //     updateStaff: async (id: string, updates: Partial<StaffMember>) => {
// //       try {
// //         const payload = { ...updates, updatedAt: now() };
// //         await updateDoc(doc(db, "users", id), payload);

// //         set((state) => {
// //           const index = state.staff.findIndex((s) => s.id === id);
// //           if (index !== -1) {
// //             state.staff[index] = { ...state.staff[index], ...payload };
// //           }
// //         });
// //       } catch (error) {
// //         console.error("Failed to update staff member", error);
// //         throw error;
// //       }
// //     },

// //     deleteStaff: async (id) => {
// //       try {
// //         const functions = getFunctions();
// //         const deleteStaffAccount = httpsCallable(
// //           functions,
// //           "deleteStaffAccount",
// //         );

// //         // Call the secure Cloud Function
// //         await deleteStaffAccount({ uid: id });

// //         // Remove them from the local UI state
// //         set((state) => {
// //           state.staff = state.staff.filter((s) => s.id !== id);
// //         });
// //       } catch (error: any) {
// //         console.error("Failed to delete staff member:", error);
// //         throw new Error(error.message || "Failed to delete staff account.");
// //       }
// //     },

// //     updateStaffProfile: async (uid: string, updates: any) => {
// //       try {
// //         await updateDoc(doc(db, "users", uid), {
// //           ...updates,
// //           updatedAt: now(),
// //         });
// //         set((state) => ({
// //           user: state.user ? { ...state.user, ...updates } : null,
// //         }));
// //       } catch (error) {
// //         throw error;
// //       }
// //     },

// //     // THE SMART IMPORT ENGINE
// //     // Checks for existing users to flag them in the staging UI
// //     // STRICT MVP IMPORT ENGINE (Database-Enforced)
// //     importUnifiedLearners: async (file: File) => {
// //       const USER_ID = getAuth().currentUser?.uid || "UnknownUser";

// //       // 1. GUARANTEED DATABASE CHECK: Do not trust local state, ask Firebase directly.
// //       const existingIds = new Set<string>();
// //       try {
// //         const learnersSnap = await getDocs(collection(db, "learners"));
// //         learnersSnap.forEach((docSnap) => {
// //           const data = docSnap.data();
// //           if (data.idNumber) {
// //             existingIds.add(String(data.idNumber).trim());
// //           }
// //         });
// //       } catch (err) {
// //         console.error("Failed to fetch existing learners for validation", err);
// //       }

// //       const validSaqaIds = new Set<string>();
// //       const validProgNames = new Set<string>();
// //       try {
// //         const progSnap = await getDocs(collection(db, "programmes"));
// //         progSnap.forEach((docSnap) => {
// //           const data = docSnap.data();
// //           if (data.saqaId) validSaqaIds.add(String(data.saqaId).trim());
// //           if (data.name)
// //             validProgNames.add(String(data.name).toLowerCase().trim());
// //         });
// //       } catch (err) {
// //         console.error("Failed to fetch programmes for validation", err);
// //       }

// //       return new Promise((resolve, reject) => {
// //         Papa.parse(file, {
// //           header: true,
// //           skipEmptyLines: true,
// //           transformHeader: (header) => header.trim(),
// //           complete: async (results) => {
// //             const rawData = results.data as any[];
// //             const errors: string[] = [];
// //             const learnersMap = new Map<string, any>();

// //             if (rawData.length === 0) {
// //               resolve({ success: 0, errors: ["CSV file is empty"] });
// //               return;
// //             }

// //             rawData.forEach((row, index) => {
// //               try {
// //                 const getVal = (possibleKeys: string[]) => {
// //                   for (const key of possibleKeys) {
// //                     const normalizedTarget = key
// //                       .toLowerCase()
// //                       .replace(/[\s_*-]/g, "");
// //                     const exactKey = Object.keys(row).find(
// //                       (k) =>
// //                         k.toLowerCase().replace(/[\s_*-]/g, "") ===
// //                         normalizedTarget,
// //                     );
// //                     if (
// //                       exactKey &&
// //                       row[exactKey] !== undefined &&
// //                       row[exactKey] !== null &&
// //                       String(row[exactKey]).trim() !== ""
// //                     ) {
// //                       return String(row[exactKey]).trim();
// //                     }
// //                   }
// //                   return "";
// //                 };

// //                 // --- DATA EXTRACTION ---
// //                 const idNumber = String(
// //                   getVal([
// //                     "nationalid",
// //                     "idnumber",
// //                     "learneralternateid",
// //                     "identitynumber",
// //                     "id",
// //                   ]),
// //                 ).trim();
// //                 const firstName = getVal([
// //                   "learnerfirstname",
// //                   "firstname",
// //                   "name",
// //                   "first",
// //                 ]);
// //                 const lastName = getVal([
// //                   "learnerlastname",
// //                   "lastname",
// //                   "surname",
// //                   "last",
// //                 ]);
// //                 let fullName = getVal(["fullname", "learnerfullname"]);
// //                 if (!fullName && (firstName || lastName))
// //                   fullName = `${firstName} ${lastName}`.trim();

// //                 const saqaId = String(
// //                   getVal(["qualificationid", "saqaid"]),
// //                 ).trim();
// //                 const progName = getVal([
// //                   "programmename",
// //                   "qualificationname",
// //                   "qualificationtitle",
// //                 ]);

// //                 //  MVP LOCK 1: STRICT DUPLICATE CHECK
// //                 if (idNumber && existingIds.has(idNumber)) {
// //                   errors.push(
// //                     `Row ${index + 2}: Skipped (Learner with ID ${idNumber} already exists in the system)`,
// //                   );
// //                   return; // Stops this row from entering the Staging Area
// //                 }

// //                 //  MVP LOCK 2: QUALIFICATION VALIDATION
// //                 const isSaqaMatch = saqaId !== "" && validSaqaIds.has(saqaId);
// //                 const isNameMatch =
// //                   progName !== "" &&
// //                   validProgNames.has(progName.toLowerCase().trim());

// //                 if (!isSaqaMatch && !isNameMatch) {
// //                   errors.push(
// //                     `Row ${index + 2}: Skipped (Qualification "${progName || saqaId}" not found in system)`,
// //                   );
// //                   return; // Stops this row from entering the Staging Area
// //                 }

// //                 // Basic validation for required fields
// //                 if (!idNumber || !fullName) {
// //                   errors.push(
// //                     `Row ${index + 2}: Skipped (Missing critical data: ID or Full Name)`,
// //                   );
// //                   return;
// //                 }

// //                 const issueDateStr =
// //                   getVal(["statementofresultsissuedate", "issuedate"]) ||
// //                   new Date().toISOString().split("T")[0];
// //                 const providerCode =
// //                   getVal(["sdpcode", "providercode"]) ||
// //                   import.meta.env.VITE_SDP_CODE ||
// //                   "SDP070824115131";

// //                 if (!learnersMap.has(idNumber)) {
// //                   learnersMap.set(idNumber, {
// //                     fullName,
// //                     idNumber,
// //                     firstName: firstName || fullName.split(" ")[0],
// //                     lastName:
// //                       lastName || fullName.split(" ").slice(1).join(" "),
// //                     email: getVal([
// //                       "learneremailaddress",
// //                       "emailaddress",
// //                       "email",
// //                     ]),
// //                     phone: getVal([
// //                       "learnercellphonenumber",
// //                       "cellphonenumber",
// //                       "phone",
// //                       "mobile",
// //                     ]),
// //                     dateOfBirth: getVal([
// //                       "learnerbirthdate",
// //                       "dateofbirth",
// //                       "dob",
// //                     ]),
// //                     isArchived: false,
// //                     isDraft: true,
// //                     qualification: {
// //                       name: progName,
// //                       saqaId: saqaId,
// //                       credits:
// //                         parseInt(getVal(["totalcredits", "credits"])) || 0,
// //                       nqfLevel: parseInt(getVal(["nqflevel", "level"])) || 0,
// //                       dateAssessed: "",
// //                     },
// //                     verificationCode:
// //                       getVal(["verificationcode"]) ||
// //                       generateSorId(fullName, issueDateStr, providerCode),
// //                     issueDate: issueDateStr,
// //                     cohortId: "Unassigned",
// //                     status: "active",
// //                     createdAt: new Date().toISOString(),
// //                     createdBy: USER_ID,
// //                   });
// //                 }
// //               } catch (err) {
// //                 errors.push(
// //                   `Row ${index + 2} Error: ${(err as Error).message}`,
// //                 );
// //               }
// //             });

// //             // --- BATCH WRITE TO STAGING ---
// //             try {
// //               const batch = writeBatch(db);
// //               let batchCount = 0;

// //               learnersMap.forEach((learner) => {
// //                 const docRef = doc(db, "staging_learners", learner.idNumber);
// //                 batch.set(docRef, learner);
// //                 batchCount++;
// //               });

// //               if (batchCount > 0) {
// //                 await batch.commit();
// //                 await get().fetchStagingLearners();
// //               }

// //               resolve({ success: batchCount, errors });
// //             } catch (error) {
// //               console.error("Batch Commit Failed:", error);
// //               reject(error);
// //             }
// //           },
// //           error: (error) => reject(error),
// //         });
// //       });
// //     },

// //     importProgrammesFromCSV: async (file: File) => {
// //       return { success: 0, errors: [] } as any;
// //     },

// //     dropLearner: async (id, reason) => {
// //       try {
// //         const existingRow = get().learners.find((l) => l.id === id);
// //         if (!existingRow) return;

// //         const timestamp = now();
// //         const enrolRef = doc(db, "enrollments", existingRow.enrollmentId);
// //         const enrolSnap = await getDoc(enrolRef);

// //         if (enrolSnap.exists()) {
// //           await updateDoc(enrolRef, {
// //             status: "dropped",
// //             exitReason: reason,
// //             exitDate: timestamp,
// //             updatedAt: timestamp,
// //           });
// //         } else {
// //           await updateDoc(doc(db, "learners", existingRow.learnerId), {
// //             status: "dropped",
// //             exitReason: reason,
// //             exitDate: timestamp,
// //             updatedAt: timestamp,
// //           });
// //         }

// //         set((state) => {
// //           const index = state.learners.findIndex((l) => l.id === id);
// //           if (index !== -1) {
// //             state.learners[index].status = "dropped";
// //             state.learners[index].exitReason = reason;
// //             state.learners[index].exitDate = timestamp;
// //           }
// //         });
// //       } catch (error) {
// //         console.error("Failed to drop learner", error);
// //         throw error;
// //       }
// //     },

// //     // FIXED: GHOST SPLIT PREVENTION
// //     // Correctly routes the update data to the correct profile and enrollment docs
// //     updateLearnerPlacement: async (enrollmentId, employerId, mentorId) => {
// //       try {
// //         const existingLearner = get().learners.find(
// //           (l) => l.enrollmentId === enrollmentId || l.id === enrollmentId,
// //         );

// //         if (!existingLearner) {
// //           throw new Error(
// //             "Cannot place learner: Enrollment record not found in local state.",
// //           );
// //         }

// //         const actualLearnerId = existingLearner.learnerId || existingLearner.id;
// //         const actualEnrollmentId =
// //           existingLearner.enrollmentId || existingLearner.id;

// //         const payload = {
// //           employerId,
// //           mentorId,
// //           placementDate: now(),
// //           updatedAt: now(),
// //         };

// //         const batch = writeBatch(db);

// //         batch.set(doc(db, "enrollments", actualEnrollmentId), payload, {
// //           merge: true,
// //         });
// //         batch.set(doc(db, "learners", actualLearnerId), payload, {
// //           merge: true,
// //         });

// //         const q = query(
// //           collection(db, "learner_submissions"),
// //           where("learnerId", "==", actualLearnerId),
// //           where("moduleType", "in", ["workplace", "qcto_workplace"]),
// //         );
// //         const submissionSnap = await getDocs(q);

// //         if (!submissionSnap.empty) {
// //           submissionSnap.forEach((docSnap) => {
// //             batch.update(docSnap.ref, {
// //               employerId: employerId,
// //               mentorId: mentorId,
// //               updatedAt: now(),
// //             });
// //           });
// //         }

// //         await batch.commit();

// //         await get().fetchLearners(true);
// //         if (get().fetchSubmissions) await get().fetchSubmissions();
// //       } catch (error: any) {
// //         console.error("Failed to update placement in Firebase:", error);
// //         throw error;
// //       }
// //     },
// //   })),
// // );
