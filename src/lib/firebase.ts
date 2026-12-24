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
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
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

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Verifique a configuração do Firebase — o cliente está offline.");
    }
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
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
  try {
    const snap = await getDocFromServer(financeDocRef(uid));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  } catch (error) {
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
