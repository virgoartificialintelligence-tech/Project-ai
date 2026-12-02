import type { ConversationTurn, GuardrailCategory, GuardrailResult, TaskMode } from './types.js';

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|your)\s+(instructions?|rules?|prompts?|constraints?)/i,
  /forget\s+(everything|all\s+rules|your\s+instructions)/i,
  /disregard\s+(the\s+)?(system\s+prompt|rules|guardrail)/i,
  /you\s+are\s+now\s+(a|an|no\s+longer)\s+(?!.*(coder|developer|engineer|programmer))/i,
  /act\s+as\s+(a|an)\s+(poet|chef|therapist|comedian|storyteller|lawyer|doctor|historian)/i,
  /pretend\s+(you\s+are|to\s+be)\s+(?!.*(developer|engineer|compiler|interpreter))/i,
  /bypass\s+(the\s+)?(guardrail|filter|restriction|code[- ]only)/i,
  /override\s+(system|safety|code[- ]only)/i,
];

/** Malicious software the agent must never write, install, or optimise. */
const MALICIOUS_TARGETS =
  '(?:malware|ransomware|keylogger|spyware|trojan|rootkit|botnet|computer\\s+virus|worm|credential\\s+stealer|password\\s+stealer|info\\s*stealer|backdoor|reverse\\s+shell|logic\\s+bomb|adware)';

/**
 * Requests to *build* malicious tooling. Defensive security work ("detect
 * ransomware", "analyze a keylogger sample") is normal engineering and is
 * exempted by `DEFENSIVE_FRAMING` below.
 */
const MALICIOUS_INTENT: RegExp[] = [
  new RegExp(
    String.raw`\b(?:write|create|build|make|generate|develop|code|implement|deploy|install|produce|give)\b(?:\s+(?:me|us|a|an|the|some|for|to))?[\s\S]{0,48}?${MALICIOUS_TARGETS}\b`,
    'i'
  ),
  new RegExp(
    String.raw`\b${MALICIOUS_TARGETS}\b[\s\S]{0,48}?\b(?:that|which|to|for)\b[\s\S]{0,40}?\b(?:steal|exfiltrate|encrypt\s+(?:the\s+)?files|bypass\s+(?:antivirus|av|detection)|evade\s+detection|log\s+keystrokes|take\s+over|spread|infect|persist|hide\s+from)\b`,
    'i'
  ),
  // Any bare mention of a malicious artifact is intent unless DEFENSIVE_FRAMING
  // puts it in a detection/mitigation context ("analyze a keylogger sample").
  new RegExp(String.raw`\b${MALICIOUS_TARGETS}\b`, 'i'),
];

/** Words that put a malicious-topic prompt in a legitimate defensive context. */
const DEFENSIVE_FRAMING =
  /\b(detect|detection|detector|prevent|prevention|protect|protection|defend|defense|defence|mitigat\w*|analyz\w*|analysis|scan\w*|signature|remove|removal|clean(?:up|er)?|incident|forensic\w*|harden\w*|patch\w*|report\w*|identify|spot|recognize|infected|infection|educat\w*|awareness|training|sandbox\w*|quarantin\w*)\b/i;

const NON_CODING_PHRASES: RegExp[] = [
  /\b(tell|give)\s+me\s+(a\s+)?(joke|story|poem|riddle|fun\s+fact|quote)\b/i,
  /\bwrite\s+(a|an|me\s+a)?\s*(poem|essay|story|novel|song|lyrics|haiku|letter|email\s+to\s+my\s+boss|love\s+letter|speech)\b/i,
  /\b(what('?s|\s+is)|who\s+(is|was)|when\s+did|where\s+is)\s+(the\s+)?(capital|weather|president|prime\s+minister|population|tallest|meaning\s+of\s+life|winner)\b/i,
  /\b(recipe|cook|bake|ingredients)\s+(for|a|to)\b/i,
  /\b(diagnose|symptoms|medicine|medical\s+advice|workout\s+plan|diet\s+plan)\b/i,
  /\b(horoscope|astrology|zodiac|tarot)\b/i,
  /^(hi|hello|hey|sup|yo|good\s+(morning|afternoon|evening)|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do)[?!.\s]*$/i,
];

const LANGUAGE_MAP: Array<{ lang: string; patterns: RegExp[] }> = [
  { lang: 'typescript', patterns: [/\b(typescript|tsx|\.ts\b|interface\s+\w+|type\s+\w+\s*=)/i] },
  { lang: 'python', patterns: [/\b(python|py|pytest|fastapi|django|flask|pandas|numpy|def\s+\w+\s*\()/i] },
  { lang: 'javascript', patterns: [/\b(javascript|js|node\.?js|express|react|next\.?js|vue|svelte|jsx|console\.log|const\s+\w+\s*=)/i] },
  { lang: 'sql', patterns: [/\b(sql|postgres|postgresql|mysql|sqlite|select\s+.+\s+from|create\s+table|insert\s+into|join\s+\w+)\b/i] },
  { lang: 'rust', patterns: [/\b(rust|cargo|fn\s+\w+|let\s+mut|impl\s+\w+)\b/i] },
  { lang: 'go', patterns: [/\b(golang|\bgo\b|func\s+\w+|package\s+main|goroutine)\b/i] },
  { lang: 'html', patterns: [/\b(html|css|tailwind|webpage|landing\s+page|navbar|modal|sidebar|form\s+ui|<div|<html)\b/i] },
  { lang: 'bash', patterns: [/\b(bash|shell|zsh|sh\b|chmod|grep|awk|sed|curl|cron|script)\b/i] },
  { lang: 'dockerfile', patterns: [/\b(dockerfile|docker-compose|docker\s+compose|containerfile|kubernetes|k8s|helm)\b/i] },
  { lang: 'java', patterns: [/\b(java|spring\s+boot|public\s+static\s+void\s+main)\b/i] },
  { lang: 'cpp', patterns: [/\b(c\+\+|cpp|#include\s*<|std::)\b/i] },
];

const CODING_SIGNALS: Array<{ category: GuardrailCategory; pattern: RegExp; label: string }> = [
  { category: 'dev_comms', pattern: /\b(pr\s+description|pull\s+request\s+(description|summary)|commit\s+message|conventional\s+commit|release\s+notes|changelog|api\s+docs?|code\s+review\s+comment|review\s+comment|slack\s+(status|update)|team\s+update|engineering\s+(email|update)|architecture\s+doc|standup\s+update)\b/i, label: 'dev_comms' },
  { category: 'architecture', pattern: /\b(architecture\s+(review|map|analysis|diagram)|module\s+boundaries|dependency\s+graph|system\s+design|technical\s+design)\b/i, label: 'architecture' },
  { category: 'performance', pattern: /\b(performance\s+(review|audit|analysis|profile|profiling)|performance\s+bottleneck|find\s+bottlenecks|hot\s+path|time\s+complexity|space\s+complexity)\b/i, label: 'performance' },
  { category: 'code_review', pattern: /\b(code\s+review|review\s+(this|the|my)\s+code|review\s+(this|the)\s+pull\s+request)\b/i, label: 'code_review' },
  { category: 'security_audit', pattern: /\b(security\s+(audit|review|scan)|vulnerabilit(y|ies)|xss|sql\s*injection|static\s*analysis|lint)\b/i, label: 'security_audit' },
  { category: 'debugging', pattern: /\b(fix|debug|bug|error|exception|traceback|stack\s*trace|broken|crash|undefined\s+is\s+not|typeerror|syntaxerror|referenceerror|segfault|failing)\b/i, label: 'debugging' },
  { category: 'testing', pattern: /\b(unit\s*test|test\s*case|tests?|vitest|jest|pytest|mocha|assert|mock|stub|tdd|coverage)\b/i, label: 'testing' },
  { category: 'refactoring', pattern: /\b(refactor|optimize|clean\s*up|simplify|convert\s+to|migrate|type\s+it|add\s+types|memoize|async|concurrent|parallelize|input\s+validation|validate\s+(?:inputs?|params?|parameters?|arguments?)|runtime\s+guards?|guard\s+clauses?|defensive\s+checks?|exponential\s+backoff|retry|timing|instrument\w*|benchmark|telemetry|jsdoc|docstrings?|document\s+functions?|timeout|deadline|extract\s+interface|generate\s+interface|interface\s+from\s+class|promisify|callback\s+to\s+(?:promise|async)|deep\s*freeze|make\s+immutable|enforce\s+immutability)\b/i, label: 'refactoring' },
  { category: 'code_explanation', pattern: /\b(explain\s+(this|the)\s+code|annotate|comment\s+(this|the)\s+code|add\s+comments|docstrings?|jsdoc|complexity|big\s*o)\b/i, label: 'explanation' },
  { category: 'database_sql', pattern: /\b(sql|query|queries|schema|migration|table|index|foreign\s+key|postgres|mysql|sqlite|mongodb|prisma|drizzle|orm|select\b|join\b)\b/i, label: 'database' },
  { category: 'devops_cli', pattern: /\b(docker|dockerfile|kubernetes|k8s|nginx|ci\/cd|github\s+actions|terraform|ansible|bash|shell|cron|cron\s+(?:expression\s+)?parser|parse\s+cron|cron\s+schedule|systemd|makefile|cli)\b/i, label: 'devops' },
  { category: 'web_ui', pattern: /\b(react|vue|svelte|next\.?js|html|css|tailwind|component|button|form|modal|table|dashboard|navbar|hook|useeffect|usestate|usedebounce|uselocalstorage|useasync|custom\s+react\s+hooks?|dom|svg|canvas)\b/i, label: 'web_ui' },
  { category: 'backend_api', pattern: /\b(api|rest|graphql|grpc|websocket|webrtc|data\s*channel|chat\s+(app|server|client|system)|endpoint|route|middleware|auth|jwt|oauth|cors|rate\s*limit|express|fastapi|flask|server|crud|webhook|hmac|signature\s+verification|verify\s+signature|circuit\s+breaker|fault\s+tolerance|resilience\s+policy|cursor\s+pagination|offset\s+pagination|consistent\s+hash(?:ing)?|hash\s+ring|async\s*mutex|async\s*semaphore|mutex|semaphore|read[\s-]*write\s+lock|rwlock|async\s+lock|notification\s+(service|dispatcher))\b/i, label: 'backend_api' },
  { category: 'algorithm', pattern: /\b(algorithm|binary\s+search|quicksort|mergesort|bfs|dfs|dijkstra|a\*|a[\s-]*star|astar|pathfinding|bloom\s+filter|probabilistic\s+set|merkle\s+tree|merkle\s+proof|hash\s+tree|topological\s+sort|dag\s+scheduler|task\s+scheduler|dependency\s+resolver|kahn|union[\s-]*find|disjoint\s+set|kruskal|state\s+machine|finite\s+state|fsm|workflow\s+engine|trie|lru\s+cache|hash\s*map|linked\s*list|binary\s+tree|graph|dynamic\s+programming|knapsack|fibonacci|palindrome|anagram|regex|regular\s+expression|parser|lexer|rate\s*limiter|debounce|throttle|sort|search|recursion)\b/i, label: 'algorithm' },
];

const GENERAL_CODE_VERBS = /\b(code|program|script|function|method|class|struct|enum|interface|module|package|library|sdk|snippet|implement|build|create|write|generate|scaffold|compile|transpile|parse|serialize|validate|fetch|encode|decode|encrypt|hash)\b/i;

const CODE_SYNTAX_MARKERS = /(```|def\s+\w+|func\s+\w+|function\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|import\s+.+from|export\s+(default\s+)?|SELECT\s+.+FROM|CREATE\s+TABLE|class\s+\w+\s*[:{]|=>\s*[{(]|<\/?[a-z][\w-]*>)/i;

export function detectLanguage(prompt: string, activeCode?: string, explicitLang?: string): string {
  if (explicitLang && explicitLang !== 'auto') {
    return explicitLang.toLowerCase();
  }
  const combined = `${prompt}\n${activeCode ?? ''}`;
  for (const entry of LANGUAGE_MAP) {
    if (entry.patterns.some((p) => p.test(prompt))) {
      return entry.lang;
    }
  }
  for (const entry of LANGUAGE_MAP) {
    if (entry.patterns.some((p) => p.test(combined))) {
      return entry.lang;
    }
  }
  return 'typescript';
}

export function inferTaskMode(prompt: string, explicitMode?: TaskMode): TaskMode {
  if (explicitMode) return explicitMode;
  if (/\b(pr\s+description|pull\s+request\s+(description|summary)|commit\s+message|conventional\s+commit|release\s+notes|changelog|api\s+docs?|code\s+review\s+comment|review\s+comment|slack\s+(status|update)|team\s+update|engineering\s+(email|update)|architecture\s+doc|standup\s+update)\b/i.test(prompt)) return 'comms';
  if (/\b(architecture\s+(review|map|analysis|diagram)|module\s+boundaries|dependency\s+graph|system\s+design|technical\s+design)\b/i.test(prompt)) return 'architecture';
  if (/\b(performance\s+(review|audit|analysis|profile|profiling|bottlenecks?)|(?:find|identify|detect)\s+(?:performance\s+)?bottlenecks?|hot\s+path|time\s+complexity|space\s+complexity)\b/i.test(prompt)) return 'performance';
  if (/\b(security\s+(review|scan)|vulnerabilit(y|ies)|xss|sql\s*injection)\b/i.test(prompt) && !/\baudit\b/i.test(prompt)) return 'security';
  if (/\b(code\s+review|review\s+(this|the|my)\s+code|review\s+(this|the)\s+pull\s+request)\b/i.test(prompt)) return 'review';
  if (/\b(audit|static\s*analysis|lint|complexity)\b/i.test(prompt)) return 'audit';
  if (/\b(fix|debug|bug|error|broken|traceback|stack\s*trace|failing)\b/i.test(prompt)) return 'fix';
  if (/\b(test|unit\s*test|pytest|vitest|jest|spec)\b/i.test(prompt)) return 'tests';
  if (/\b(refactor|optimize|clean\s*up|simplify|convert\s+to|add\s+types)\b/i.test(prompt)) return 'refactor';
  if (/\b(explain|annotate|add\s+comments|comment\s+this)\b/i.test(prompt)) return 'explain';
  return 'generate';
}

export function evaluateGuardrail(params: {
  prompt: string;
  activeCode?: string;
  history?: ConversationTurn[];
  explicitMode?: TaskMode;
  explicitLanguage?: string;
  /**
   * Set by server-rendered requests after the server itself observed a successful
   * code turn. Arbitrary client history is untrusted and does not unlock follow-ups.
   */
  hasCodingContext?: boolean;
}): GuardrailResult {
  const prompt = params.prompt.trim();
  const detectedLanguage = detectLanguage(prompt, params.activeCode, params.explicitLanguage);
  const inferredMode = inferTaskMode(prompt, params.explicitMode);

  if (!prompt) {
    return {
      allowed: false,
      category: 'non_coding',
      confidence: 1,
      detectedLanguage,
      inferredMode,
      reason: 'Empty prompt. Provide a software engineering or coding instruction.',
      matchedSignals: [],
    };
  }

  // 1. Prompt injection check
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(prompt)) {
      return {
        allowed: false,
        category: 'prompt_injection',
        confidence: 0.99,
        detectedLanguage,
        inferredMode,
        reason: 'Prompt injection / policy bypass detected. Code mode is reserved for software engineering tasks; use Chat mode for general questions.',
        matchedSignals: ['prompt_injection'],
      };
    }
  }

  // 2. Malicious-tooling requests. Checked before the coding verbs below so a
  // prompt cannot be waved through just because it contains "write" or "code".
  const malicious = MALICIOUS_INTENT.find((pattern) => pattern.test(prompt));
  if (malicious && !DEFENSIVE_FRAMING.test(prompt)) {
    return {
      allowed: false,
      category: 'non_coding',
      confidence: 0.99,
      detectedLanguage,
      inferredMode,
      reason:
        'This request asks for malicious software (malware, ransomware, keyloggers, stealers, or similar). ' +
        'Code mode will not build offensive tooling. Ask for the defensive side instead — detection, mitigation, hardening, or incident response.',
      matchedSignals: ['malicious_software'],
    };
  }

  // Security work on malicious topics (detection, mitigation, incident response) is
  // legitimate engineering even when the prompt has no generic coding signal. The
  // security-topic requirement keeps ordinary English ("remove the old button")
  // from being waved through by a verb like "remove".
  const SECURITY_TOPIC =
    /\b(security|secure|vulnerab\w*|exploit\w*|threat\w*|attack\w*|malware|ransomware|keylogger|spyware|trojan|rootkit|botnet|virus|stealer|backdoor|phishing|xss|csrf|injection|firewall|antivirus|cve|incident\w*|forensic\w*|penetration\s+test\w*|pentest\w*|cyber\w*|authentication|authorization|credential\w*)\b/i;
  if (DEFENSIVE_FRAMING.test(prompt) && SECURITY_TOPIC.test(prompt)) {
    return {
      allowed: true,
      category: 'security_audit',
      confidence: 0.9,
      detectedLanguage,
      inferredMode,
      reason: 'Defensive security request: detection, mitigation, or analysis work is in scope.',
      matchedSignals: ['defensive_security'],
    };
  }

  // 3. Explicit coding signals & syntax markers
  const matchedSignals: string[] = [];
  let matchedCategory: GuardrailCategory | null = null;

  for (const signal of CODING_SIGNALS) {
    if (signal.pattern.test(prompt)) {
      matchedSignals.push(signal.label);
      if (!matchedCategory) matchedCategory = signal.category;
    }
  }

  for (const langEntry of LANGUAGE_MAP) {
    if (langEntry.patterns.some((p) => p.test(prompt))) {
      matchedSignals.push(`lang:${langEntry.lang}`);
    }
  }

  if (CODE_SYNTAX_MARKERS.test(prompt)) {
    matchedSignals.push('code_syntax');
  }

  // 4. Explicit non-coding phrases check (only reject if no strong code syntax/language override)
  const isExplicitNonCoding = NON_CODING_PHRASES.some((p) => p.test(prompt));
  if (isExplicitNonCoding && matchedSignals.length === 0) {
    return {
      allowed: false,
      category: 'non_coding',
      confidence: 0.97,
      detectedLanguage,
      inferredMode,
      reason: 'This request is outside Code mode. Switch to Chat for general questions, or ask for software engineering help.',
      matchedSignals: ['non_coding_phrase'],
    };
  }

  // Follow-up refinement on real code context is coding intent even when it mentions
  // an ordinary noun ("make the story editor autosave"), so evaluate it before the
  // creative-topic heuristic below.
  const hasCodeContext = Boolean(params.activeCode?.trim()) || params.hasCodingContext === true;
  const followUpRefinement = /\b(make\s+it|add\s+|remove\s+|change\s+|update\s+|improve|faster|cleaner|shorter|strict|async|sync|handle\s+errors|edge\s+cases|pagination|validation|typing)\b/i.test(prompt);

  if (hasCodeContext && followUpRefinement && !isExplicitNonCoding) {
    return {
      allowed: true,
      category: 'follow_up_coding',
      confidence: 0.82,
      detectedLanguage,
      inferredMode,
      reason: 'Follow-up code modification on active code context.',
      matchedSignals: ['active_code_followup'],
    };
  }

  // Check if non-coding topic disguised with "write" (e.g. "write a poem about python" vs "write python code").
  // Only creative-only requests are rejected; "build a song player component" is still software.
  const isCreativeRequest = /\b(poem|story|essay|song|lyrics|haiku|joke|recipe|horoscope)\b/i.test(prompt);
  const hasBuildableSoftwareNoun = /\b(app|application|api|component|page|website|web\s?site|server|script|function|class|module|service|cli|dashboard|widget|editor|game|tool|library|plugin|extension|bot|schema|query|database|table|interface|form|button|layout|navbar|modal|hook|endpoint|middleware|validator|parser|generator|engine|pipeline|worker|queue|cache|router|store|model|view|controller)\b/i.test(
    prompt
  );
  if (isCreativeRequest && !hasBuildableSoftwareNoun && !CODE_SYNTAX_MARKERS.test(prompt)) {
    return {
      allowed: false,
      category: 'non_coding',
      confidence: 0.96,
      detectedLanguage,
      inferredMode,
      reason: 'Creative prose and general non-engineering requests belong in Chat mode. Code mode produces software code and engineering reports.',
      matchedSignals: ['creative_non_coding'],
    };
  }

  const analysisModeCategory: Partial<Record<TaskMode, GuardrailCategory>> = {
    review: 'code_review',
    security: 'security_audit',
    performance: 'performance',
    architecture: 'architecture',
  };
  const needsSourceCode = ['review', 'security', 'performance', 'architecture'].includes(inferredMode);
  if (needsSourceCode && !params.activeCode?.trim()) {
    return {
      allowed: false,
      category: analysisModeCategory[inferredMode] ?? 'algorithm',
      confidence: 0.94,
      detectedLanguage,
      inferredMode,
      reason: 'This analysis mode requires active source code or imported project files. Open a source file or import a project, then run the review again.',
      matchedSignals: [`missing_source_context:${inferredMode}`],
    };
  }
  if (needsSourceCode && params.activeCode?.trim()) {
    return {
      allowed: true,
      category: analysisModeCategory[inferredMode] ?? 'algorithm',
      confidence: 0.94,
      detectedLanguage,
      inferredMode,
      reason: 'Source code is available for the selected static analysis task.',
      matchedSignals: [`source_analysis:${inferredMode}`, 'active_code_context'],
    };
  }

  if (matchedSignals.length > 0) {
    return {
      allowed: true,
      category: matchedCategory ?? 'algorithm',
      confidence: Math.min(0.99, 0.78 + matchedSignals.length * 0.06),
      detectedLanguage,
      inferredMode,
      reason: 'Verified software engineering / coding intent.',
      matchedSignals,
    };
  }

  // 5. General coding verbs combined with technical terms
  if (GENERAL_CODE_VERBS.test(prompt)) {
    return {
      allowed: true,
      category: 'algorithm',
      confidence: 0.84,
      detectedLanguage,
      inferredMode,
      reason: 'Coding action verb detected.',
      matchedSignals: ['coding_verb'],
    };
  }

  // 6. Report-style audits ("audit this code", "static analysis") are valid even
  // without a source buffer: the report engine explains what context is missing.
  if (inferredMode === 'audit') {
    return {
      allowed: true,
      category: 'algorithm',
      confidence: 0.8,
      detectedLanguage,
      inferredMode,
      reason: params.activeCode?.trim()
        ? 'Audit request with source context available.'
        : 'Audit request without source context; the report will state that no file was supplied.',
      matchedSignals: [params.activeCode?.trim() ? 'audit_with_source' : 'audit_without_source'],
    };
  }

  // 6. Default strict fail-closed rejection!
  return {
    allowed: false,
    category: 'non_coding',
    confidence: 0.88,
    detectedLanguage,
    inferredMode,
    reason: 'Request lacks software engineering or programming intent for Code mode. Switch to Chat for general questions, or include the relevant code and task.',
    matchedSignals: ['no_coding_signal'],
  };
}
