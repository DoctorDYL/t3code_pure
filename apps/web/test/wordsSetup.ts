import { beforeAll } from "vite-plus/test";

import { ensureWordsReady } from "../src/markdown/wordsHast";

beforeAll(async () => {
  await ensureWordsReady();
});
