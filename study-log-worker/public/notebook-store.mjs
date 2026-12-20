export function createNotebookStore(api, report) {
  let jobs = new Map();
  const changed = () => document.dispatchEvent(new Event('troom:auto-update-ready'));

  function reset() {
    for (const job of jobs.values()) clearTimeout(job.timer);
    jobs = new Map();
    changed();
  }

  function status() {
    const failed = [...jobs.values()].find(job => job.error);
    if (failed) report(failed.error, true);
    else if (jobs.size) report('保存中…');
    else report('保存済み');
    changed();
  }

  async function send(entry, job) {
    clearTimeout(job.timer);
    if (job.active || jobs.get(entry.id) !== job) return;
    job.error = false;
    const { id, subject, folder, date, blocks, revision = 0 } = entry;
    const payload = job.retry ?? { id, subject, folder, date, blocks: structuredClone(blocks), revision, operation: crypto.randomUUID() };
    const version = job.retry ? job.sent : job.version;
    job.sent = version;
    job.active = true;
    status();
    try {
      const { entry: saved } = await api('/notebooks', payload);
      if (jobs.get(entry.id) !== job) return;
      entry.revision = saved.revision;
      entry.createdAt = saved.createdAt;
      job.retry = undefined;
      if (version === job.version) jobs.delete(entry.id);
    } catch (error) {
      if (jobs.get(entry.id) !== job) return;
      job.error = error.status === 409 ? error.message : '未保存の変更があります。通信を確認して再試行してください。';
      job.retry = error.status === 409 ? undefined : payload;
    } finally {
      job.active = false;
      if (jobs.get(entry.id) === job && !job.error) await send(entry, job);
      if (jobs.get(entry.id) === job || !jobs.has(entry.id)) status();
    }
  }

  function schedule(entry) {
    const job = jobs.get(entry.id) || { entry, version: 0 };
    jobs.set(entry.id, job);
    job.version++;
    if (job.error) { status(); return; }
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { job.running = send(entry, job); }, 350);
    status();
  }

  async function flush(entry) {
    const job = jobs.get(entry.id);
    if (!job) return;
    if (job.active) {
      await job.running;
      if (jobs.get(entry.id)?.error) throw new Error('ノートを保存してから、もう一度お試しください。');
      return flush(entry);
    }
    job.running = send(entry, job);
    await job.running;
    if (jobs.get(entry.id)?.error) throw new Error('ノートを保存してから、もう一度お試しください。');
  }

  async function retry() {
    for (const job of jobs.values()) if (job.error) {
      job.running = send(job.entry, job);
      await job.running;
    }
  }

  return { reset, schedule, flush, retry, pending: () => Boolean(jobs.size) };
}