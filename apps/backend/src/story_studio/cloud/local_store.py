import json

from ..repository import compact, stamp


class CloudLocalStore:
    def __init__(self, repository):
        self.repo = repository

    def link(self, project):
        row = self.repo.connection.execute('SELECT * FROM cloud_links WHERE project_id=?', (project,)).fetchone()
        return dict(row) if row else None

    def save_link(self, project, cloud_id, endpoint, account, revision=0, baseline=None, cache=None):
        with self.repo.transaction():
            self.repo.connection.execute('INSERT INTO cloud_links VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET cloud_id=excluded.cloud_id,endpoint=excluded.endpoint,account=excluded.account,revision=excluded.revision,baseline_hash=excluded.baseline_hash,file_cache=excluded.file_cache',
                (project, cloud_id, endpoint, account, revision, baseline, compact(cache or {})))

    def pending(self, project):
        rows = self.repo.connection.execute("SELECT * FROM cloud_outbox WHERE project_id=? AND status IN ('ready','uploading','conflict') ORDER BY created_at", (project,)).fetchall()
        return [dict(row) for row in rows]

    def enqueue(self, identity, project, base, source, details):
        with self.repo.transaction():
            self.repo.connection.execute('INSERT INTO cloud_outbox VALUES (?,?,?,?,?,?,?,?)', (identity, project, base, source, compact(details), 'ready', None, stamp()))

    def outbox_status(self, identity, status, error=None):
        self.repo.connection.execute('UPDATE cloud_outbox SET status=?,error=? WHERE id=?', (status, error, identity))

    def acknowledge(self, row, revision):
        data = json.loads(row['details'])
        with self.repo.transaction():
            self.repo.connection.execute("UPDATE cloud_outbox SET status='complete',error=NULL WHERE id=?", (row['id'],))
            self.repo.connection.execute('UPDATE cloud_links SET revision=?,baseline_hash=?,file_cache=? WHERE project_id=?',
                (revision, row['source_hash'], compact(data['cache']), row['project_id']))

    def job(self, identity):
        row = self.repo.connection.execute('SELECT details FROM cloud_jobs WHERE id=?', (identity,)).fetchone()
        return json.loads(row[0]) if row else None

    def save_job(self, job):
        self.repo.connection.execute('INSERT INTO cloud_jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET details=excluded.details', (job['id'], compact(job)))

    def recover_jobs(self):
        for row in self.repo.connection.execute('SELECT details FROM cloud_jobs').fetchall():
            job = json.loads(row[0])
            if job['status'] == 'running':
                job.update(status='interrupted', error='Cloud transfer was interrupted. Local files and the durable upload queue were retained. Retry sync or restore.')
                self.save_job(job)

    def journal(self, identity, details):
        self.repo.connection.execute('INSERT INTO cloud_restores VALUES (?,?)', (identity, compact(details)))

    def journals(self):
        return [(row[0], json.loads(row[1])) for row in self.repo.connection.execute('SELECT id,details FROM cloud_restores').fetchall()]

    def clear_journal(self, identity):
        self.repo.connection.execute('DELETE FROM cloud_restores WHERE id=?', (identity,))

    def lease_request(self, project, candidate):
        self.repo.connection.execute('INSERT OR IGNORE INTO cloud_lease_requests VALUES (?,?)', (project, candidate))
        return self.repo.connection.execute('SELECT request_id FROM cloud_lease_requests WHERE project_id=?', (project,)).fetchone()[0]

    def clear_lease_request(self, project):
        self.repo.connection.execute('DELETE FROM cloud_lease_requests WHERE project_id=?', (project,))
