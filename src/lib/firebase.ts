import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  type User
} from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe
} from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import type { FinanceData } from "../legacy/data";
import {
  buildFirestoreFinancePayload,
  estimateUtf8Bytes,
  FIRESTORE_DOC_MAX_BYTES
} from "./syncLogic";

const app = initializeApp(firebaseConfig);
export const db = (() => {
  try {
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
})();
export const auth = getAuth(app);

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write"
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isFirestoreOfflineError(error: unknown): boolean {
  const code = String((error as { code?: string })?.code || "").toLowerCase();
  if (code === "unavailable") return true;
  const message = (
    error instanceof Error ? error.message : String(error || "")
  ).toLowerCase();
  return (
    message.includes("the client is offline")
    || message.includes("could not reach cloud firestore backend")
    || message.includes("code=unavailable")
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createOfflineError(original: unknown): Error & { code: string } {
  const message =
    original instanceof Error ? original.message : "Failed to get document because the client is offline.";
  const err = new Error(message) as Error & { code: string };
  err.code = "unavailable";
  return err;
}

export async function testConnection(): Promise<void> {
  const attempt = async () => {
    await getDocFromServer(doc(db, "test", "connection"));
  };
  try {
    await attempt();
  } catch (error) {
    if (!isFirestoreOfflineError(error)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    await waitMs(1500);
    try {
      await attempt();
    } catch (retryError) {
      if (isFirestoreOfflineError(retryError)) {
        console.warn("Firestore temporariamente inacessível (modo offline até reconectar).");
      }
    }
  }
}

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });
googleProvider.addScope(GOOGLE_DRIVE_SCOPE);

// Strictly in-memory OAuth access token cache (never persisted in localStorage/sessionStorage).
let cachedDriveAccessToken: string | null = null;

export function getCachedDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function clearCachedDriveAccessToken(): void {
  cachedDriveAccessToken = null;
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    cachedDriveAccessToken = credential.accessToken;
  }
  return result.user;
}

/** Requests an in-memory Google Drive access token via popup when needed (e.g., after reload or email sign-in). */
export async function requestGoogleDriveAccessToken(): Promise<string> {
  const driveProvider = new GoogleAuthProvider();
  driveProvider.addScope(GOOGLE_DRIVE_SCOPE);
  driveProvider.setCustomParameters({
    prompt: "consent",
    login_hint: auth.currentUser?.email || ""
  });
  const result = await signInWithPopup(auth, driveProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error("Não foi possível obter autorização do Google Drive.");
  }
  cachedDriveAccessToken = credential.accessToken;
  return credential.accessToken;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  return result.user;
}

export async function registerWithEmail(email: string, password: string): Promise<User> {
  const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
  try {
    await sendEmailVerification(result.user);
  } catch {
    // Verification can be retried from the verification gate screen.
  }
  return result.user;
}

export async function resendVerificationEmail(user: User): Promise<void> {
  await sendEmailVerification(user);
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser(): Promise<void> {
  cachedDriveAccessToken = null;
  await signOut(auth);
}

export function financeDocPath(uid: string): string {
  return `users/${uid}/financeData/current`;
}

export function financeDocRef(uid: string) {
  return doc(db, "users", uid, "financeData", "current");
}

export async function fetchFinanceDocument(
  uid: string
): Promise<Record<string, unknown> | null> {
  const path = financeDocPath(uid);
  try {
    const snap = await getDoc(financeDocRef(uid));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchFinanceDocumentFromServer(
  uid: string
): Promise<Record<string, unknown> | null> {
  const path = financeDocPath(uid);
  const runGet = async () => {
    const snap = await getDocFromServer(financeDocRef(uid));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  };
  try {
    return await runGet();
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      if (typeof navigator === "undefined" || navigator.onLine !== false) {
        await waitMs(1200);
        try {
          return await runGet();
        } catch (retryError) {
          if (isFirestoreOfflineError(retryError)) {
            console.warn("Firestore offline na inicialização; usando cache local até reconectar.");
            throw createOfflineError(retryError);
          }
          handleFirestoreError(retryError, OperationType.GET, path);
        }
      }
      console.warn("Dispositivo offline; usando cache local até reconectar.");
      throw createOfflineError(error);
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveFinanceDocument(
  uid: string,
  source: FinanceData,
  clientUpdatedAt: number,
  options: { isCreate?: boolean; resetAt?: number } = {}
): Promise<void> {
  const path = financeDocPath(uid);
  const payload = buildFirestoreFinancePayload(source, uid, clientUpdatedAt, options.resetAt || 0);
  const byteSize = estimateUtf8Bytes(payload);
  if (byteSize > FIRESTORE_DOC_MAX_BYTES) {
    throw new Error(
      "Os dados excedem o limite seguro de armazenamento na nuvem (900 KB). Exporte um backup JSON e remova registros antigos."
    );
  }

  try {
    const ref = financeDocRef(uid);
    let isCreate = options.isCreate;
    if (isCreate === undefined) {
      const existing = await getDoc(ref);
      isCreate = !existing.exists();
    }

    if (isCreate) {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await setDoc(
        ref,
        {
          ...payload,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
    }
  } catch (error) {
    handleFirestoreError(
      error,
      options.isCreate ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export function subscribeFinanceDocument(
  uid: string,
  onData: (
    remote: Record<string, unknown> | null,
    hasPendingWrites: boolean,
    fromCache: boolean
  ) => void,
  onError: (error: unknown) => void
): Unsubscribe {
  const path = financeDocPath(uid);
  return onSnapshot(
    financeDocRef(uid),
    { includeMetadataChanges: true },
    (snapshot) => {
      onData(
        snapshot.exists() ? (snapshot.data() as Record<string, unknown>) : null,
        snapshot.metadata.hasPendingWrites,
        snapshot.metadata.fromCache
      );
    },
    (error) => {
      onError(error);
      if (isFirestoreOfflineError(error)) {
        console.warn("Sincronização em tempo real aguardando reconexão com o Firestore.");
        return;
      }
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch {
        // Error was already logged structurally and forwarded to onError.
      }
    }
  );
}

export function friendlyAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || "";
  switch (code) {
    case "auth/popup-closed-by-user":
      return "Login cancelado antes de concluir.";
    case "auth/popup-blocked":
      return "O navegador bloqueou a janela de login. Permita pop-ups para continuar.";
    case "auth/cancelled-popup-request":
      return "Já existe uma tentativa de login em andamento.";
    case "auth/invalid-email":
      return "Informe um endereço de e-mail válido.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "E-mail ou senha incorretos.";
    case "auth/email-already-in-use":
      return "Este e-mail já está cadastrado. Tente entrar ou recuperar sua senha.";
    case "auth/weak-password":
      return "A senha precisa ter pelo menos 6 caracteres.";
    case "auth/too-many-requests":
      return "Muitas tentativas seguidas. Aguarde alguns instantes e tente novamente.";
    case "auth/operation-not-allowed":
      return "O login por e-mail e senha ainda não foi ativado no Firebase Console. Use o Google ou ative o provedor E-mail/senha.";
    case "auth/network-request-failed":
      return "Sem conexão com a internet. Verifique sua rede e tente novamente.";
    default:
      return "Não foi possível concluir a autenticação. Tente novamente.";
  }
}
