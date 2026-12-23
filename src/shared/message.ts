/**
 * Plain-text message formatting. No theme, no small caps, no kaomoji:
 * the bot talks like a normal tool.
 */

export function formatAlert(options: {
  emoji?: string;
  message: string;
  example?: string;
}): string {
  const head = options.emoji ? `${options.emoji} ` : '';
  const example = options.example ? ` Example: ${options.example}` : '';
  return `${head}${options.message}${example}`;
}

export function formatUsageCard(options: {
  command: string;
  usage?: string;
  examples?: readonly string[] | string[];
  prefix?: string;
}): string {
  const prefix = options.prefix ?? '';
  const command = options.command.replace(/^[:!#$/.]+\s*/, '');
  const head = `${prefix}${command}`;
  const example = options.examples?.[0]?.trim();
  if (example) {
    const body = example.replace(/^[:!#$/.]+\s*/, '');
    const full = body.toLowerCase().startsWith(command.toLowerCase())
      ? `${prefix}${body}`
      : `${head} ${body}`;
    return `Invalid usage. Example: ${full}`;
  }
  if (options.usage) {
    return `Invalid usage. Usage: ${head} ${options.usage}`;
  }
  return `Invalid usage for ${head}`;
}
