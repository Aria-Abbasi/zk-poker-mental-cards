const repositoryRoot = new URL(".", import.meta.url).pathname;

export default {
  root: repositoryRoot,
  test: {
    environment: "node",
    include: ["web/tests/**/*.test.ts"],
    testTimeout: 120000,
    hookTimeout: 120000,
    pool: "forks",
    reporters: "default",
  },
};
