CREATE TABLE telegram_group_checkins (
    id text PRIMARY KEY REFERENCES telegram_inbox(id),
    bot_id text NOT NULL,
    chat_id bigint NOT NULL CHECK (chat_id < 0),
    message_thread_id bigint CHECK (message_thread_id > 0),
    actor_id text NOT NULL REFERENCES users(id),
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE telegram_group_checkin_attendees (
    checkin_id text NOT NULL REFERENCES telegram_group_checkins(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id),
    attended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (checkin_id, user_id)
);

CREATE TABLE telegram_group_checkin_prompts (
    bot_id text NOT NULL,
    chat_id bigint NOT NULL CHECK (chat_id < 0),
    thread_key bigint NOT NULL CHECK (thread_key >= 0),
    actor_id text NOT NULL REFERENCES users(id),
    source_update_id text NOT NULL REFERENCES telegram_inbox(id),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (bot_id, chat_id, thread_key, actor_id)
);
