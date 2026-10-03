export const PLAYWRIGHT_TERMINAL_COMMAND_PATTERN =
  /((?:npx|pnpm exec|pnpm|yarn|bunx|bun)\s+playwright\s+(?:show-report|show-trace|test|install)(?:[^\r\n]*?))(?:\s{2,}|║|$|\r|\n)/;

export interface ExtractedTerminalCommand {
  startIndex: number;
  length: number;
  command: string;
}

export function extractPlaywrightTerminalCommand(line: string): ExtractedTerminalCommand | undefined {
  const match = line.match(PLAYWRIGHT_TERMINAL_COMMAND_PATTERN);
  if (!match) {
    return undefined;
  }
  return {
    startIndex: match.index!,
    length: match[1].length,
    command: match[1].trim(),
  };
}
