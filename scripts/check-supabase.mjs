/**
 * ApplyEase database check
 * ---------------------------------------------------------------------------
 * Verifies the Supabase project is reachable and that every ApplyEase table
 * exists using a minimal schema-health RPC. Run it after applying supabase/schema.sql:
 *
 *   npm run db:check
 *
 * Exit code 0 = schema installed; 1 = missing tables or bad config.
 */

import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY;

if (!url || !key || url.includes('YOUR_')) {
  console.error('✗ Missing credentials. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or VITE_ equivalents) in .env');
  process.exit(1);
}

const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const tables = [
  ['profiles', 'User accounts'],
  ['application_type_registry', 'Application type IDs'],
  ['application_types', 'Application types'],
  ['applications', 'Applications'],
  ['signature_assets', 'Signature assets'],
  ['stamp_assets', 'Official seals'],
  ['audit_logs', 'Audit trail'],
  ['notifications', 'Notifications']
];

const { data, error } = await supabase.rpc('applyease_schema_health');
if (error) {
  console.error(`✗ Supabase schema check failed (${error.code || 'request_error'}). Run supabase/schema.sql in the SQL Editor.`);
  process.exit(1);
}

const tableStatus = data?.tables;
const missing = tables.filter(([table]) => tableStatus?.[table] !== true);
for (const [table, label] of tables) {
  console.log(`${tableStatus?.[table] === true ? '✓' : '✗'} ${table.padEnd(18)} ${label}`);
}
if (data?.version !== 2 || missing.length) {
  console.error(`${missing.length || 1} schema item(s) are missing or outdated. Run supabase/schema.sql in the Supabase SQL Editor.`);
  process.exit(1);
}
console.log(`All ${tables.length} ApplyEase tables are present (schema v${data.version}).`);
