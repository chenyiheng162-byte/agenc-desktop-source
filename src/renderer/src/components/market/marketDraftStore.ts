/** Public text only. In particular, never persist the wallet parameters or file picker state. */
export interface PublicFields {
  request: string;
  criteria: string;
  date: string;
  reviewText: string;
  reviewUnit: string;
  agentId?: string;
  reward?: string;
  usdc?: boolean;
  days?: string;
  slots?: string;
  reputation?: string;
  mask?: string;
  fileNames?: string;
}

export interface SavedForm {
  revision: string;
  at: number;
  fields: PublicFields;
}

/** Read-only purchases set aside by the person after an inconclusive answer. */
export interface PurchaseCheck {
  id: string;
  /** When it was set aside. One of an earlier version does not say. */
  at?: number;
  refusal?: string;
  jobId?: string;
  slot: string;
  draft?: SavedForm;
}

export interface PurchaseBook {
  checks?: PurchaseCheck[];
  drafts: Record<string, SavedForm | undefined>;
  posts?: import("./postList.js").SavedPosts;
  /** Public change requests only. No attachments or approval state. */
  changes?: Record<string, { jobId: string; text: string; at: number; revision?: string }>;
  /** Separate from the editable forms. An empty slot denotes a pre-drafts purchase. */
  pending: { id: string; slot: string; refusal?: string; retry?: { jobId: string; revision: string } } | null;
}

let opening: Promise<IDBDatabase> | undefined;
function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("agenc.market.forms", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("wallets");
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error("Close other Market windows and try again."));
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) { db.close(); return; }
      db.onclose = db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
  }).catch(error => {
    opening = undefined;
    throw error;
  });
}

/**
 * IndexedDB serializes read/write transactions across windows. Read the current
 * revision inside the transaction, and wait for the durable commit before any
 * wallet call. A crash leaves either the entire previous or the entire next book.
 */
export async function editBook(scope: string, change: (book: PurchaseBook) => void): Promise<PurchaseBook> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("wallets", "readwrite", { durability: "strict" });
    const store = tx.objectStore("wallets");
    const read = store.get(scope);
    let book: PurchaseBook;
    tx.onabort = () => reject(tx.error ?? new Error("Market could not save this form."));
    tx.oncomplete = () => resolve(book);
    read.onsuccess = () => {
      try {
        book = read.result === undefined ? { drafts: {}, pending: null } : read.result;
        // A damaged reservation is not evidence that no money moved.
        if (!book?.drafts || typeof book.drafts !== "object" || Array.isArray(book.drafts) ||
            (book.pending !== null && (typeof book.pending?.id !== "string" || !book.pending.id ||
              typeof book.pending.slot !== "string" || (book.pending.slot !== "" &&
                book.pending.slot !== "post" && !book.pending.slot.startsWith("hire:"))))) {
          throw new Error("Market could not read your previous purchase.");
        }
        if (book.checks !== undefined && (!Array.isArray(book.checks) || book.checks.some(check =>
          typeof check?.id !== "string" || !check.id || typeof check.slot !== "string" ||
          (check.jobId !== undefined && (typeof check.jobId !== "string" || !check.jobId))))) {
          throw new Error("Market could not read unconfirmed purchases.");
        }
        const held = book.posts?.pending;
        if (book.posts !== undefined && (!Array.isArray(book.posts?.rows) ||
            held !== undefined && [held?.id, held?.jobId, held?.revision].some(key => typeof key !== "string" || !key))) {
          throw new Error("Market could not read the previous post.");
        }
        const before = JSON.stringify(book);
        for (const [key, note] of Object.entries(book.changes ?? {})) {
          if (!note || typeof note.text !== "string" || note.text.length > 2000 ||
              !Number.isFinite(note.at) || Date.now() - note.at >= 30 * 86_400_000)
            delete book.changes![key];
        }
        change(book);
        // Reading a pending ID must still work when storage is full.
        if (JSON.stringify(book) !== before) store.put(book, scope);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
  });
}
