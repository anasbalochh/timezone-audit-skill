import pg from 'pg'

// A date column stays what it is: '2026-05-04'
pg.types.setTypeParser(1082, (text) => text)

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
export const query = async (sql, values = []) => (await pool.query(sql, values)).rows
