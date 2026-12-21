/** Pure text transforms for spoken output and prompt templating. */

export const fillPrompt = (template: string, vars: Record<string, string>) =>
  template.replace(/(?<!\{)\{(\w+)\}(?!\})/g, (m, k) => vars[k] ?? m);

/** Collapses path-like tokens to their basename so speech sounds natural. */
export const speechPathTokens = (text: string) =>
  text
    .split(/(\s+)/)
    .map((part) => {
      if (!part.includes("/")) return part;
      let end = part.length;
      while (end > 0 && ".,!?;:".includes(part.charAt(end - 1))) end--;
      const trailing = part.slice(end);
      const core = part.slice(0, end);
      const pieces = core.split("/");
      const tail = pieces[pieces.length - 1];
      const valid = pieces.every(
        (piece, index) => /^[\w.-]+$/.test(piece) || (index === 0 && piece === ""),
      );
      const plainEnglishSlash =
        pieces.length === 2 && !core.startsWith("/") && !tail.includes(".");
      if (!valid || !tail || plainEnglishSlash) return part;
      return `${tail}${trailing}`;
    })
    .join("");

/** Strips markdown formatting so spoken replies sound like plain speech. */
export const forSpeech = (t: string) =>
  speechPathTokens(
    (t || "")
      .replace(/```[\s\S]*?```/g, " code block omitted. ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\[\]()]*)\]\(([^()]*)\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "link"),
  )
    .replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/[#*_>|]/g, " ")
    .replace(/;/g, ", ")
    .replace(/:\s/g, ", ")
    .replace(/\s{2,}/g, " ");

export const pathTail = (path: string | null | undefined) =>
  (path || "").split(/[\\/]/).filter(Boolean).pop() || path || "?";
