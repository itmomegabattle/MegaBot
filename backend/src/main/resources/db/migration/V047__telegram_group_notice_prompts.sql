CREATE TABLE telegram_group_notice_prompts (
    source_update_id text PRIMARY KEY REFERENCES telegram_inbox(id),
    bot_id text NOT NULL,
    chat_id bigint NOT NULL CHECK (chat_id < 0),
    thread_key bigint NOT NULL CHECK (thread_key >= 0),
    actor_id text NOT NULL REFERENCES users(id),
    competency_id text NOT NULL REFERENCES competencies(id),
    expires_at timestamptz NOT NULL,
    consumed_update_id text UNIQUE REFERENCES telegram_inbox(id)
);

CREATE UNIQUE INDEX telegram_group_notice_prompt_open_idx
    ON telegram_group_notice_prompts (bot_id, chat_id, thread_key, actor_id)
    WHERE consumed_update_id IS NULL;
