import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate, templateVarNames } from 'cortico/core/template.ts';
import { estimateTokens } from 'cortico/core/util.ts';
import { SteamWorld } from '../src/world.ts';

const PROMPT_FILE = fileURLToPath(new URL('../src/ENV_PROMPT.md', import.meta.url));
const DESCRIBE_FILE = join(process.cwd(), 'describe.json');

function makeWorld(patch: Record<string, unknown> = {}): SteamWorld {
  return new SteamWorld(
    {
      enabled: true,
      steamPath: 'E:\\definitely-not-a-steam-dir',
      steamId: '',
      apiKey: '',
      timeoutMs: 3000,
      ...patch,
    } as never,
    'Asia/Shanghai',
  );
}

describe('环境提示词的占位符、契约同步与 Token 预算', () => {
  it('模板里用到的每个占位符都有值（未声明的会原样留在提示词里）', () => {
    const names = templateVarNames(readFileSync(PROMPT_FILE, 'utf8'));
    expect(names.length).toBeGreaterThan(0);

    const vars = makeWorld().envPromptVars() ?? {};
    for (const name of names) {
      expect(Object.prototype.hasOwnProperty.call(vars, name), `缺少变量 ${name}`).toBe(true);
    }
  });

  it('读不到 Steam 时返回空串而不是抛错（空串走模板缺省文案）', () => {
    const vars = makeWorld().envPromptVars();
    expect(typeof vars['steam.now']).toBe('string');
    expect(typeof vars['steam.account']).toBe('string');
    expect(typeof vars['steam.capabilities']).toBe('string');
    expect(typeof vars['steam.chat_mode']).toBe('string');
  });

  it('每个占位符都写了缺省文案，避免出现残句', () => {
    const template = readFileSync(PROMPT_FILE, 'utf8');
    for (const name of templateVarNames(template)) {
      const bare = new RegExp(`\\{\\{\\s*${name.replace('.', '\\.')}\\s*\\}\\}`);
      expect(bare.test(template), `${name} 没有 | 缺省文案`).toBe(false);
    }
  });

  it('模板用到的占位符都在 promptDocs.vars 里声明了且每项都有说明', () => {
    const doc = makeWorld().webUi('zh').promptDocs?.find((d) => d.role === 'envPrompt');
    expect(doc, 'World 该声明 role=envPrompt 的模板').toBeTruthy();

    const declared = (doc!.vars ?? []).map((v) => v.name).sort();
    const used = templateVarNames(readFileSync(PROMPT_FILE, 'utf8')).sort();
    expect(declared, '模板用到的占位符都要在 vars 里声明').toEqual(used);

    for (const variable of doc!.vars ?? []) {
      expect(variable.description?.trim(), `${variable.name} 缺说明`).toBeTruthy();
    }
  });

  it('ENV_PROMPT.md 与 describe.json prompts[0].content 逐字一致，且各档位 Token 严格在预算红线内', () => {
    const template = readFileSync(PROMPT_FILE, 'utf8');
    const describe = JSON.parse(readFileSync(DESCRIBE_FILE, 'utf8')) as {
      prompts?: Array<{ content: string }>;
    };
    expect(describe.prompts?.[0]?.content.replace(/\r\n?/g, '\n').trim()).toBe(template.replace(/\r\n?/g, '\n').trim());

    const defaultWorld = makeWorld();
    const renderedDefault = renderTemplate(template, defaultWorld.envPromptVars());
    expect(estimateTokens(renderedDefault)).toBeLessThanOrEqual(260);

    const wireOf = (w: SteamWorld) =>
      JSON.stringify(w.tools().map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters })));

    const minimalWorld = makeWorld({ toolset: 'minimal' });
    expect(minimalWorld.tools().map((t) => t.name)).toEqual(['steam_now']);
    expect(estimateTokens(wireOf(minimalWorld))).toBeLessThanOrEqual(80);

    expect(defaultWorld.tools()).toHaveLength(10);
    expect(estimateTokens(wireOf(defaultWorld))).toBeLessThanOrEqual(1100);

    const fullWorld = makeWorld({ toolset: 'full' });
    expect(fullWorld.tools()).toHaveLength(14);
    expect(estimateTokens(wireOf(fullWorld))).toBeLessThanOrEqual(1500);
  });
});
