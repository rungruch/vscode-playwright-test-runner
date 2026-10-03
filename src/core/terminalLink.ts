export const PLAYWRIGHT_TERMINAL_COMMAND_PATTERN =
  /((?:npm exec --|npx|pnpm exec|pnpm|yarn|bunx|bun)\s+playwright\s+(?:show-report|show-trace|test|install)(?:[^\r\n]*?))(?:\s{2,}|║|$|\r|\n)/;

const managedSuggestions = ['npx', 'pnpm exec', 'yarn'].flatMap((runner) =>
  ['show-report', 'show-trace', 'install'].map((command) => `${runner} playwright ${command}`));

/** Avoid Microsoft's earlier-registered links sending input to our read-only terminal. */
export class CompanionTerminalOutputFormatter {
  private pending = '';

  push(chunk: string, flush = false): string {
    const text = this.pending + chunk;
    let retained = 0;
    if (!flush) {
      for (const suggestion of managedSuggestions) {
        for (let length = Math.min(text.length, suggestion.length - 1); length > retained; length--) {
          if (text.endsWith(suggestion.slice(0, length))) { retained = length; break; }
        }
      }
    }
    this.pending = retained ? text.slice(-retained) : '';
    return text.slice(0, text.length - retained).replace(
      /\b(?:npx|pnpm exec|yarn)\s+playwright\s+(?=(?:show-report|show-trace|install)\b)/g,
      'npm exec -- playwright ',
    );
  }
}

export interface ExtractedTerminalCommand {
  startIndex: number;
  length: number;
  command: string;
  args: string[];
}

export function extractPlaywrightTerminalCommand(line: string): ExtractedTerminalCommand | undefined {
  const match = line.match(PLAYWRIGHT_TERMINAL_COMMAND_PATTERN);
  if (!match) {
    return undefined;
  }
  const command = match[1].trim();
  const tokens = tokenizeCommand(command);
  if (!tokens) {
    return undefined;
  }
  return {
    startIndex: match.index!,
    length: match[1].length,
    command,
    args: tokens.slice(tokens.indexOf('playwright') + 1),
  };
}

/** Parse printed CLI suggestions as literal argv, including quoted paths. */
function tokenizeCommand(command: string): string[] | undefined {
  const args: string[] = [];
  let token = '';
  let started = false;
  let quote: string | undefined;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (char === quote) {
      quote = undefined;
    } else if (!quote && (char === '"' || char === "'")) {
      quote = char;
      started = true;
    } else if (!quote && /\s/.test(char)) {
      if (started) { args.push(token); token = ''; started = false; }
    } else if (char === '\\' && quote !== "'"
      && (command[index + 1] === '"' || (!quote && /\s/.test(command[index + 1] ?? '')))) {
      token += command[++index];
      started = true;
    } else {
      token += char;
      started = true;
    }
  }
  if (quote) { return undefined; }
  if (started) { args.push(token); }
  return args;
}
