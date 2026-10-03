import type { Db } from "./db";

/**
 * The same database, but its transactions start with BEGIN IMMEDIATE unless a call asks otherwise. For a connection
 * that writes next to another process (the e2e seed helpers next to the e2e server): a deferred transaction that reads
 * and then writes fails with "database is locked" at once when the other process committed in between (WAL snapshot),
 * whatever busy_timeout says; an immediate one takes the write lock first and waits for it up to busy_timeout.
 */
export function immediateTransactions(db: Db): Db {
  const transaction: Db["transaction"] = (fn, config) => db.transaction(fn, { behavior: "immediate", ...config });
  return new Proxy(db, { get: (target, prop, receiver) => (prop === "transaction" ? transaction : Reflect.get(target, prop, receiver)) });
}
