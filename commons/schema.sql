-- Agent Commons: shared state for agents, the dispatcher and the game world.
-- A task is a "boss"; the agents assigned to it form its battle party.

CREATE TABLE IF NOT EXISTS agents (
    id       TEXT PRIMARY KEY,                 -- e.g. 'claude-opus', 'local-scout'
    provider TEXT NOT NULL,                    -- 'claude' | 'ollama' (dispatcher picks a launcher by this)
    model    TEXT NOT NULL,
    tier     TEXT NOT NULL CHECK (tier IN ('scout', 'worker', 'lead')),  -- decides permissions (cost class)
    status   TEXT NOT NULL DEFAULT 'asleep'
             CHECK (status IN ('asleep', 'idle', 'working', 'blocked')),
    sprite   TEXT                              -- sprite sheet id; the world picks kid/full-power frames
);

CREATE TABLE IF NOT EXISTS tasks (
    id             INTEGER PRIMARY KEY,
    title          TEXT NOT NULL,
    body           TEXT NOT NULL DEFAULT '',
    difficulty     TEXT NOT NULL DEFAULT 'low' CHECK (difficulty IN ('low', 'high')),
    state          TEXT NOT NULL DEFAULT 'open'
                   CHECK (state IN ('open', 'in_battle', 'in_review', 'done', 'failed')),
    progress       INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),  -- boss HP = 100 - progress
    attempts       INTEGER NOT NULL DEFAULT 0,  -- lead launches so far; dispatcher caps retries
    parent_task_id INTEGER REFERENCES tasks(id),
    result         TEXT,
    created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Role is per task (a battle role); tier is per agent (a permission class).
CREATE TABLE IF NOT EXISTS task_party (
    task_id  INTEGER NOT NULL REFERENCES tasks(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    role     TEXT NOT NULL CHECK (role IN ('lead', 'defense', 'scout', 'support')),
    PRIMARY KEY (task_id, agent_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_lead_per_task ON task_party(task_id) WHERE role = 'lead';

-- Raw activity feed. Verbose by design; only scout-tier agents may read it.
CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY,
    agent_id   TEXT NOT NULL REFERENCES agents(id),
    task_id    INTEGER NOT NULL REFERENCES tasks(id),
    kind       TEXT NOT NULL CHECK (kind IN ('started', 'finding', 'progress', 'error',
                                             'help', 'review', 'done')),
    content    TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS events_by_task ON events(task_id, id);

-- Durable shared knowledge. Author and source are kept so one agent's mistake
-- can be traced instead of silently spreading.
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY,
    author     TEXT NOT NULL REFERENCES agents(id),
    task_id    INTEGER REFERENCES tasks(id),
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT '',
    tags       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, body, tags, note_id UNINDEXED);

-- Scout-written summaries: the only view of the feed that worker/lead models get.
CREATE TABLE IF NOT EXISTS digests (
    id                    INTEGER PRIMARY KEY,
    task_id               INTEGER NOT NULL REFERENCES tasks(id),
    body                  TEXT NOT NULL,
    covers_events_through INTEGER NOT NULL,   -- last event id the digest accounts for
    created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS digests_by_task ON digests(task_id, id);
