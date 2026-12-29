export const MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6' };

// Every `claude` call then uses the CLI login, and code that an agent wrote cannot read these keys.
for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'SNYK_TOKEN', 'CLAUDECODE']) delete process.env[name];
