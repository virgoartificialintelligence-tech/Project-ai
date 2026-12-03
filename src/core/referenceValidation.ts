import { RequestError } from './errors.js';
import type {
  ReferenceConcept,
  ReferenceRepositoryAnalysis,
} from './types.js';

const MAX_FILES = 10;
const MAX_CONCEPTS = 100;

function boundedString(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => boundedString(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * Rebuilds a reference analysis from untrusted JSON. Only documented fields are
 * retained, all strings are bounded, and unknown fields are discarded.
 */
export function normalizeReferenceAnalysis(value: unknown): ReferenceRepositoryAnalysis | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError('Invalid referenceAnalysis: expected a JSON object.');
  }
  const raw = value as Record<string, unknown>;
  const repoRaw = raw.repository;
  if (!repoRaw || typeof repoRaw !== 'object' || Array.isArray(repoRaw)) {
    throw new RequestError('Invalid referenceAnalysis: repository metadata is required.');
  }
  const repo = repoRaw as Record<string, unknown>;
  const fullName = boundedString(repo.fullName, 200);
  if (!fullName) throw new RequestError('Invalid referenceAnalysis: repository.fullName is required.');

  const rawConcepts = raw.concepts;
  if (!Array.isArray(rawConcepts)) {
    throw new RequestError('Invalid referenceAnalysis: concepts must be an array.');
  }
  const concepts: ReferenceConcept[] = rawConcepts.slice(0, MAX_CONCEPTS).map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new RequestError(`Invalid referenceAnalysis: concept ${index + 1} must be an object.`);
    }
    const concept = item as Record<string, unknown>;
    const category = boundedString(concept.category, 20);
    if (!['architecture', 'technology', 'pattern', 'quality', 'workflow'].includes(category)) {
      throw new RequestError(`Invalid referenceAnalysis: concept ${index + 1} has an invalid category.`);
    }
    const id = boundedString(concept.id, 80);
    const name = boundedString(concept.name, 120);
    const summary = boundedString(concept.summary, 320);
    const adaptation = boundedString(concept.adaptation, 320);
    if (!id || !name || !summary || !adaptation) {
      throw new RequestError(`Invalid referenceAnalysis: concept ${index + 1} is incomplete.`);
    }
    return {
      id,
      name,
      category: category as ReferenceConcept['category'],
      summary,
      adaptation,
      evidence: stringList(concept.evidence, 5, 240),
      signals: stringList(concept.signals, 10, 40),
      localHint: boundedString(concept.localHint, 60) || undefined,
    };
  });

  const filesInspected = Array.isArray(raw.filesInspected)
    ? raw.filesInspected.slice(0, MAX_FILES).map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new RequestError(`Invalid referenceAnalysis: filesInspected[${index}] must be an object.`);
        }
        const file = item as Record<string, unknown>;
        const path = boundedString(file.path, 260);
        if (!path) throw new RequestError(`Invalid referenceAnalysis: filesInspected[${index}].path is required.`);
        return {
          path,
          reason: boundedString(file.reason, 120) || 'inspected',
          truncated: file.truncated === true,
        };
      })
    : [];

  return {
    repository: {
      owner: boundedString(repo.owner, 100),
      name: boundedString(repo.name, 120),
      fullName,
      url: boundedString(repo.url, 400),
      description: boundedString(repo.description, 500),
      defaultBranch: boundedString(repo.defaultBranch, 200) || 'main',
      primaryLanguage: boundedString(repo.primaryLanguage, 80) || null,
      license: boundedString(repo.license, 120) || null,
      stars: typeof repo.stars === 'number' && Number.isFinite(repo.stars)
        ? Math.max(0, Math.floor(repo.stars))
        : 0,
      topics: stringList(repo.topics, 12, 60),
    },
    summary: boundedString(raw.summary, 900),
    concepts,
    filesInspected,
    warnings: stringList(raw.warnings, 10, 240),
  };
}