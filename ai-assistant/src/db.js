require("dotenv").config();
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL topilmadi");

const isLocalDb =
  process.env.DATABASE_URL.includes("127.0.0.1") ||
  process.env.DATABASE_URL.includes("localhost");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocalDb ? false : { rejectUnauthorized: false },
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_notes (
      id SERIAL PRIMARY KEY,
      category VARCHAR(50) DEFAULT 'loyiha',
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ai_messages (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      role VARCHAR(20) NOT NULL,
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

module.exports = { pool, initDB };
