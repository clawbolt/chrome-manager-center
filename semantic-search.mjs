export const EMBEDDING_MODEL = "qwen3-embedding:0.6b";
const OLLAMA_EMBED_URL = "http://127.0.0.1:11434/api/embed";

export function embeddingText(page) {
  return `${page.title || ""}\n${page.url}`;
}

export async function embedTexts(inputs) {
  const response = await fetch(OLLAMA_EMBED_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: inputs,
      dimensions: 256,
      keep_alive: "10m",
    }),
  });
  if (!response.ok) throw new Error(`Ollama 返回 ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data.embeddings) || data.embeddings.length !== inputs.length) {
    throw new Error("Ollama 未返回完整向量");
  }
  return data.embeddings;
}

export function rankPages(pages, query, queryEmbedding, now = Date.now()) {
  const needle = query.trim().toLocaleLowerCase();

  // ponytail: local linear scan is enough for a personal history; add a vector index past ~50k URLs.
  return pages
    .map((page) => {
      const haystack = `${page.title}\n${page.url}`.toLocaleLowerCase();
      const keyword = keywordScore(haystack, needle);
      const semantic = queryEmbedding && page.embedding
        ? cosineSimilarity(queryEmbedding, page.embedding)
        : 0;
      const ageDays = Math.max(0, now - page.visitedAt) / 86_400_000;
      const recency = Math.exp(-ageDays / 90);
      const frequency = Math.min(Math.log1p(page.visitCount || 1) / 8, 1);
      return {
        page,
        keyword,
        semantic,
        score: semantic * 0.65 + keyword * 0.25 + recency * 0.08 + frequency * 0.02,
      };
    })
    .filter(({ keyword, semantic }) => keyword > 0 || semantic >= 0.5)
    .sort((a, b) => b.score - a.score || b.page.visitedAt - a.page.visitedAt)
    .map(({ page }) => page);
}

function keywordScore(haystack, needle) {
  if (haystack.includes(needle)) return 1;
  const tokens = needle.split(/\s+/).filter(Boolean);
  return tokens.length
    ? tokens.filter((token) => haystack.includes(token)).length / tokens.length
    : 0;
}

function cosineSimilarity(left, right) {
  if (left.length !== right.length || !left.length) return 0;
  let dot = 0;
  let leftLength = 0;
  let rightLength = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftLength += left[index] ** 2;
    rightLength += right[index] ** 2;
  }
  return dot / Math.sqrt(leftLength * rightLength);
}
