import { readFileSync } from "fs";
import { parse as parseYaml } from "yaml";

export type ProjectConfig = {
  path: string;
  description: string;
  stack: string;
  deploy?: string;
  test?: string;
  model?: string;
  max_turns?: number;
  allowed_tools?: string[];
  disallowed_tools?: string[];
};

let projects: Record<string, ProjectConfig> = {};

export function loadProjects(configPath = "system/projects.yaml") {
  const raw = parseYaml(readFileSync(configPath, "utf-8"));
  projects = raw.projects ?? {};
  console.log(`[projects] ${Object.keys(projects).length} proyectos cargados`);
  return projects;
}

export function getProject(key: string): ProjectConfig | null {
  return projects[key] ?? null;
}

export function getAllProjects(): Record<string, ProjectConfig> {
  return projects;
}

export function projectsSummary(): string {
  return Object.entries(projects)
    .map(([key, p]) => `- ${key}: ${p.description} [${p.stack}] → ${p.path}`)
    .join("\n");
}
