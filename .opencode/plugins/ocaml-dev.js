import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(pluginDir, "../..");
const ocamlDevRoot = path.join(repositoryRoot, "plugins", "ocaml-dev");
const skillsDir = path.join(ocamlDevRoot, "skills");
const commandsDir = path.join(ocamlDevRoot, "commands");

function parseFrontmatter(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: source };

  const data = {};
  let lastKey = null;
  for (const rawLine of match[1].split(/\r?\n/)) {
    if (/^\s/.test(rawLine) && lastKey !== null) {
      const value = rawLine.trim();
      if (value) {
        data[lastKey] = data[lastKey] ? `${data[lastKey]} ${value}` : value;
      }
      continue;
    }

    const colon = rawLine.indexOf(":");
    if (colon <= 0) continue;
    const key = rawLine.slice(0, colon).trim();
    let value = rawLine.slice(colon + 1).trim();
    if (/^(>[+-]?|[|][+-]?)$/.test(value)) value = "";
    data[key] = value;
    lastKey = key;
  }

  for (const key of Object.keys(data)) {
    data[key] = data[key].replace(/^(["'])([\s\S]*)\1$/, "$2");
  }

  return { data, body: match[2] };
}

function loadSkills() {
  if (!fs.existsSync(skillsDir)) return [];

  const skills = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillPath = path.join(skillsDir, entry.name, "SKILL.md");
    if (!fs.existsSync(skillPath)) continue;

    const { data, body } = parseFrontmatter(fs.readFileSync(skillPath, "utf8"));
    const name = data.name || entry.name;
    skills.push({
      id: `ocaml-dev-${entry.name}`,
      name: `ocaml-dev: ${name}`,
      ...(data.description ? { description: data.description } : {}),
      path: skillPath,
      content: body,
    });
  }
  return skills;
}

function collectMarkdownFiles(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(fullPath, files);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files;
}

function tokenizeArguments(raw) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function expandCommandTemplate(template, rawArguments) {
  const raw = rawArguments ?? "";
  const tokens = tokenizeArguments(raw);
  let highestPosition = 0;
  for (const match of template.matchAll(/\$([1-9]\d*)/g)) {
    highestPosition = Math.max(highestPosition, Number(match[1]));
  }

  const hasPlaceholder = /\$ARGUMENTS\b|\$[1-9]\d*/.test(template);
  let text = template.replace(/\$ARGUMENTS\b|\$([1-9]\d*)/g, (match, position) => {
    if (!position) return raw;
    const index = Number(position);
    if (index > tokens.length) return "";
    if (index === highestPosition) return tokens.slice(index - 1).join(" ");
    return tokens[index - 1];
  });

  if (!hasPlaceholder && raw.trim()) {
    text = `${text}\n\n${raw.trim()}`;
  }
  return text;
}

function loadCommands(ctx) {
  const commands = [];
  for (const file of collectMarkdownFiles(commandsDir)) {
    const { data, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));
    const name = path
      .relative(commandsDir, file)
      .replace(/\.md$/, "")
      .split(path.sep)
      .join("/");
    const template = body.trim();

    commands.push({
      name: `ocaml-dev/${name}`,
      ...(data.description ? { description: data.description } : {}),
      execute: async ({ sessionID, prompt, delivery }) => {
        const rawArguments = typeof prompt?.text === "string" ? prompt.text : "";
        await ctx.session.prompt({
          ...prompt,
          sessionID,
          text: expandCommandTemplate(template, rawArguments),
          delivery,
        });
      },
    });
  }
  return commands;
}

export default {
  id: "ocaml-dev",
  async setup(ctx) {
    if (!ctx?.skill || typeof ctx.skill.transform !== "function") return;

    const skills = loadSkills();
    try {
      await ctx.skill.transform((editor) => {
        for (const skill of skills) {
          try {
            editor.add(skill);
          } catch (error) {
            console.error(`[ocaml-dev] could not register skill "${skill.id}":`, error);
          }
        }
      });
    } catch (error) {
      console.error("[ocaml-dev] skill registration failed:", error);
    }

    if (!ctx.command || typeof ctx.command.transform !== "function") return;

    const commands = loadCommands(ctx);
    try {
      await ctx.command.transform((editor) => {
        for (const command of commands) {
          try {
            editor.add(command);
          } catch (error) {
            console.error(`[ocaml-dev] could not register command "${command.name}":`, error);
          }
        }
      });
    } catch (error) {
      console.error("[ocaml-dev] command registration failed:", error);
    }
  },
};
