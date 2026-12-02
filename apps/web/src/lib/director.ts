/**
 * The scripted director: dependable, zero-key, instant. Maps a spoken
 * phrase to a director command. An LLM adapter can sit in front of this
 * later; the tool surface stays the same.
 */

export interface PlannedCommand {
  kind: "command";
  command: string;
  payload: Record<string, unknown>;
  /** Short ack line, shown as an agent caption in the program feed. */
  say: string;
}

export interface PlannedClip {
  kind: "clip";
  say: string;
}

export type Plan = PlannedCommand | PlannedClip | null;

export function planPhrase(rawText: string): Plan {
  const text = rawText.toLowerCase().trim();

  if (
    /(how('| i)s the stream|how('| i)s it looking|stream stats|show (me )?(the )?stats|any viewers)/.test(
      text,
    )
  ) {
    return {
      kind: "command",
      command: "stats",
      payload: { seconds: 10 },
      say: "pulling live stream stats",
    };
  }

  if (/(lower third|introduce me|put (up )?my name|name ?tag)/.test(text)) {
    return {
      kind: "command",
      command: "lower_third",
      payload: {},
      say: "lower third is up",
    };
  }

  if (/(clip (that|it|this)|clip the last|make a clip|save that)/.test(text)) {
    return { kind: "clip", say: "cutting a clip of that" };
  }

  if (
    /(take us to (a )?break|we'?ll be right back|brb|going on a break|roll the break)/.test(
      text,
    )
  ) {
    return {
      kind: "command",
      command: "countdown",
      payload: { seconds: 10 },
      say: "rolling a ten second break",
    };
  }

  if (/(we'?re back|back to the show|end the break)/.test(text)) {
    return {
      kind: "command",
      command: "clear",
      payload: {},
      say: "clearing the feed",
    };
  }

  const said = text.match(/^say[,!.]?\s+(.+)$/);
  if (said?.[1]) {
    return {
      kind: "command",
      command: "caption",
      payload: { text: said[1], seconds: 6 },
      say: said[1],
    };
  }

  return null;
}
