import { stageBackup } from "./backup-stage";
import { InputError } from "./input-error";

async function main(): Promise<void> {
  if (process.argv.length !== 3) throw new InputError("Usage: node dist/check-backup.js <backup.zip>");
  const { sessions, media } = await stageBackup(process.argv[2]);
  console.log("Backup checks passed. No archive was changed.");
  console.log(`Sessions: ${sessions.length}. Unfinished: ${sessions.filter(r => !r.session.finishedAt).length}. Image files: ${media.size}.`);
}

void main().catch(error => {
  console.error(error instanceof InputError ? error.message : "Backup check failed.");
  process.exitCode = 1;
});
