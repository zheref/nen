import MarkdownIt from "markdown-it";

const parser = new MarkdownIt({ html: true });

/** Read the token stream, including the source line ranges of nested blocks. */
export function parseMarkdown(source: string): ReturnType<MarkdownIt["parse"]> {
  return parser.parse(source, {});
}
