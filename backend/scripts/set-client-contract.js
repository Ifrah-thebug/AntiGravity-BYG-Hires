/**
 * Save a .docx as a client's company contract template.
 *   node scripts/set-client-contract.js <client-email> <file.docx> [--apply]
 * Without --apply it only checks the file and the client account.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

async function main() {
  const apply = process.argv.includes('--apply');
  const [email, file] = process.argv.slice(2).filter((a) => a !== '--apply');
  if (!email || !file) throw new Error('Usage: node scripts/set-client-contract.js <client-email> <file.docx> [--apply]');
  const db = require('../src/services/workforce/db');
  const cc = require('../src/services/workforce/clientContract');
  const { importDocx } = require('../src/services/workforce/docxImport');

  const client = await db.getClientForUser({ email });
  if (!client) throw new Error(`No client account for ${email}`);
  const { document, fields, warnings } = await importDocx(fs.readFileSync(file));
  const clean = cc.toTemplateDocument(cc.sanitizeDocument(document));
  console.log(`Client: ${client.name} (${client.activated ? 'activated' : 'NOT activated'})`);
  console.log(`Fields found: ${fields.join(', ') || 'none'}`);
  warnings.forEach((w) => console.log(`Warning: ${w}`));

  const existing = await db.getClientContractTemplate(client.id);
  if (existing) console.log(`Existing template: "${existing.name}", updated ${existing.updatedAt} — would be replaced`);
  if (!apply) return console.log('Check only. Add --apply to save.');
  const fileName = path.basename(file);
  await db.saveClientContractTemplate(client.id, { name: fileName.replace(/\.docx$/i, ''), fileName, document: clean }, 'script');
  return console.log('Saved.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
