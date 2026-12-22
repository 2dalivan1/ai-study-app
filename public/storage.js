const STORAGE_KEY = 'studyRecords';
const MIGRATED_KEY = 'studyRecordsMigratedToSupabase';
let migrationInProgress = null;

async function recordsRequest(method, { subject, records, legacy, id } = {}) {
  const url = new URL('/api/records', location.origin);
  if (subject !== undefined) url.searchParams.set('subject', subject);
  const options = { method };
  if (method !== 'GET') {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(method === 'DELETE' ? { id } : { records, legacy });
  }
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '학습 기록을 처리하지 못했습니다.');
  return data;
}

async function migrateLegacyRecords() {
  if (!migrationInProgress) {
    migrationInProgress = (async () => {
      if (localStorage.getItem(MIGRATED_KEY) === 'done') return;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) return;
      const records = JSON.parse(raw);
      if (!Array.isArray(records)) throw new Error('기존 학습 기록을 읽을 수 없습니다.');
      if (records.length) await recordsRequest('POST', { records, legacy: true });
      localStorage.setItem(MIGRATED_KEY, 'done');
    })();
  }
  try {
    await migrationInProgress;
  } finally {
    migrationInProgress = null;
  }
}
