import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { getLegalActions } from "../features/game-engine/engine";
import type { GameState } from "../features/game-engine/types";

type CoachMessage = {
    id: string;
    role: "user" | "assistant";
    text: string;
    summary?: string | null;
    recommendedAction?: string | null;
    confidence?: "low" | "medium" | "high" | null;
};

type CoachPanelProps = {
    gameState: GameState;
};

const COACH_SERVER_URL = import.meta.env.VITE_COACH_SERVER_URL ?? "http://127.0.0.1:8787";
const COACH_PRESET_PROMPTS = [
    {
        label: "GTO",
        prompt: "Give me the most theory-aligned play and sizing.",
    },
    {
        label: "Exploit",
        prompt: "Give me the best exploitative adjustment versus a population leak.",
    },
    {
        label: "Sizing",
        prompt: "Focus on bet sizing only and keep the answer concise.",
    },
];

function getDefaultPrompt(): string {
    return "What is the best play here?";
}

function createCoachRequest(gameState: GameState, prompt: string, sessionId: string | null) {
    const currentActor =
        gameState.players.find((player) => player.seatIndex === gameState.betting.currentActorSeatIndex) ?? null;
    const legalActions = currentActor ? getLegalActions(gameState, currentActor.id) : [];
    const heroPlayerId = gameState.players.find((player) => player.isHero)?.id ?? null;

    return {
        prompt,
        sessionId,
        snapshot: {
            handNumber: gameState.handNumber,
            street: gameState.street,
            heroPlayerId,
            legalActions,
            gameState,
        },
    };
}

function buildMessage(role: CoachMessage["role"], text: string, extras: Omit<CoachMessage, "id" | "role" | "text"> = {}) {
    return {
        id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role,
        text,
        ...extras,
    };
}

function SendIcon() {
    return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className="coach-panel__button-icon">
            <path d="M3.5 10l12.5-6-4.2 6 4.2 6-12.5-6z" fill="currentColor" />
        </svg>
    );
}

function renderInlineMarkdown(text: string): ReactNode[] {
    const nodes: ReactNode[] = [];
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let lastIndex = 0;

    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match.index > lastIndex) {
            nodes.push(text.slice(lastIndex, match.index));
        }

        const token = match[0];

        if (token.startsWith("**")) {
            nodes.push(
                <strong key={`${match.index}-bold`}>
                    {token.slice(2, -2)}
                </strong>
            );
        } else {
            nodes.push(
                <code key={`${match.index}-code`} className="coach-panel__inline-code">
                    {token.slice(1, -1)}
                </code>
            );
        }

        lastIndex = match.index + token.length;
    }

    if (lastIndex < text.length) {
        nodes.push(text.slice(lastIndex));
    }

    return nodes;
}

function renderMarkdownMessage(text: string): ReactNode {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const blocks: ReactNode[] = [];
    let paragraphLines: string[] = [];
    let listItems: string[] = [];

    function flushParagraph() {
        if (paragraphLines.length === 0) {
            return;
        }

        blocks.push(
            <p key={`coach-paragraph-${blocks.length}`} className="coach-panel__markdown-paragraph">
                {renderInlineMarkdown(paragraphLines.join(" "))}
            </p>
        );
        paragraphLines = [];
    }

    function flushList() {
        if (listItems.length === 0) {
            return;
        }

        blocks.push(
            <ul key={`coach-list-${blocks.length}`} className="coach-panel__markdown-list">
                {listItems.map((item, index) => (
                    <li key={`coach-list-item-${blocks.length}-${index}`}>
                        {renderInlineMarkdown(item)}
                    </li>
                ))}
            </ul>
        );
        listItems = [];
    }

    for (const rawLine of lines) {
        const line = rawLine.trim();

        if (!line) {
            flushParagraph();
            flushList();
            continue;
        }

        if (/^[-*]\s+/.test(line)) {
            flushParagraph();
            listItems.push(line.replace(/^[-*]\s+/, ""));
            continue;
        }

        if (/^[A-Za-z][A-Za-z0-9\s-]*:$/.test(line)) {
            flushParagraph();
            flushList();
            blocks.push(
                <p key={`coach-heading-${blocks.length}`} className="coach-panel__markdown-heading">
                    <strong>{renderInlineMarkdown(line)}</strong>
                </p>
            );
            continue;
        }

        flushList();
        paragraphLines.push(line);
    }

    flushParagraph();
    flushList();

    return <>{blocks}</>;
}

export function CoachPanel({ gameState }: CoachPanelProps) {
    const [prompt, setPrompt] = useState(getDefaultPrompt);
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [messages, setMessages] = useState<CoachMessage[]>([]);
    const [isSending, setIsSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const messagesRef = useRef<HTMLDivElement | null>(null);
    const pendingScrollMessageIdRef = useRef<string | null>(null);

    useLayoutEffect(() => {
        const messageId = pendingScrollMessageIdRef.current;

        if (!messageId) {
            return;
        }

        const messageElement = messagesRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);

        if (messageElement && messagesRef.current) {
            messagesRef.current.scrollTop = messageElement.offsetTop;
            pendingScrollMessageIdRef.current = null;
        }
    }, [messages]);

    async function handleAskCoach(nextPrompt?: string) {
        const trimmedPrompt = (nextPrompt ?? prompt).trim();

        if (!trimmedPrompt || isSending) {
            return;
        }

        const userMessage = buildMessage("user", trimmedPrompt);
        pendingScrollMessageIdRef.current = userMessage.id;
        setMessages((previous) => [...previous, userMessage]);
        setPrompt("");
        setIsSending(true);
        setError(null);

        try {
            const response = await fetch(`${COACH_SERVER_URL}/api/coach`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                },
                body: JSON.stringify(createCoachRequest(gameState, trimmedPrompt, sessionId)),
            });

            const payload = (await response.json()) as
                | {
                      ok: true;
                      sessionId: string | null;
                      text: string;
                      summary: string;
                      recommendedAction: string | null;
                      confidence: "low" | "medium" | "high" | null;
                  }
                | {
                      ok: false;
                      error: string;
                  };

            if (!response.ok || !payload.ok) {
                throw new Error("error" in payload ? payload.error : "Coach request failed.");
            }

            setSessionId(payload.sessionId);
            setMessages((previous) => [
                ...previous,
                buildMessage("assistant", payload.text, {
                    summary: payload.summary,
                    recommendedAction: payload.recommendedAction,
                    confidence: payload.confidence,
                }),
            ]);
        } catch (requestError) {
            const message = requestError instanceof Error ? requestError.message : "Coach request failed.";
            setError(message);
        } finally {
            setIsSending(false);
        }
    }

    function handlePresetPrompt(nextPrompt: string) {
        void handleAskCoach(nextPrompt);
    }

    function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (event.key !== "Enter" || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
            return;
        }

        event.preventDefault();
        void handleAskCoach();
    }

    return (
        <article className="panel coach-panel" aria-label="Coach panel">
            {/* <div className="panel__header">
                <h2>Coach</h2>
                <span>{sessionId ? `Thread ${sessionId.slice(0, 12)}` : "New session"}</span>
            </div> */}

            <div className="coach-panel__messages" aria-live="polite" ref={messagesRef}>
                {messages.length > 0 ? (
                    messages.map((message) => (
                        <article
                            key={message.id}
                            className={`coach-panel__message coach-panel__message--${message.role}`}
                            data-message-id={message.id}
                        >
                            <div className="coach-panel__message-header">
                                <strong>{message.role === "user" ? "You" : "Coach"}</strong>
                                {message.role === "assistant" && message.confidence ? (
                                    <span>{message.confidence} confidence</span>
                                ) : null}
                            </div>
                            {message.role === "assistant" ? (
                                <div className="coach-panel__message-body">{renderMarkdownMessage(message.text)}</div>
                            ) : (
                                <p className="coach-panel__message-text">{message.text}</p>
                            )}
                            {message.summary ? <small>{message.summary}</small> : null}
                            {message.recommendedAction ? (
                                <small>Recommended action: {message.recommendedAction}</small>
                            ) : null}
                        </article>
                    ))
                ) : ""}
                <div className="coach-panel__messages-spacer" aria-hidden="true" />
            </div>

            <div className="coach-panel__composer">
                <div className="coach-panel__presets" aria-label="Preset prompts">
                    {COACH_PRESET_PROMPTS.map((preset) => (
                        <button
                            key={preset.label}
                            type="button"
                            className="coach-panel__preset-button"
                            onClick={() => handlePresetPrompt(preset.prompt)}
                        >
                            {preset.label}
                        </button>
                    ))}
                </div>

                <div className="coach-panel__prompt-row">
                    <label className="coach-panel__prompt">
                        <textarea
                            value={prompt}
                            rows={3}
                            onChange={(event) => setPrompt(event.target.value)}
                            onKeyDown={handlePromptKeyDown}
                            aria-label="Prompt"
                            placeholder="Ask for a line, range note, or exploitative adjustment"
                        />
                    </label>

                    <button
                        className="coach-panel__icon-button coach-panel__icon-button--primary"
                        type="button"
                        onClick={() => void handleAskCoach()}
                        disabled={isSending}
                        aria-label={isSending ? "Asking coach" : "Ask coach"}
                        title={isSending ? "Asking coach" : "Ask coach"}
                        >
                            {isSending ? <span className="coach-panel__spinner" aria-hidden="true" /> : <SendIcon />}
                    </button>
                </div>

                {error ? <p className="coach-panel__error">{error}</p> : null}
            </div>
        </article>
    );
}
