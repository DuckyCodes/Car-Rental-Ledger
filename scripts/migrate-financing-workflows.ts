import Database from "better-sqlite3";
import { installVehicleFinancingSchema } from "../server/vehicleFinancingApi";

const databasePath = process.env.RENTAL_LEDGER_DB_PATH || "data/rental-ledger.sqlite";
const db = new Database(databasePath);
try {
  installVehicleFinancingSchema(db);
  console.log(JSON.stringify({ databasePath, migration: "vehicle financing workflow schema installed", idempotent: true }));
} finally { db.close(); }
