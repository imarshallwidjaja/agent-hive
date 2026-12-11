/**
 * Bundles the plugin and its separately importable activation and verified reader modules.
 * The v2 host provides `effect` and `@opencode/plugin` at runtime and requires a single Effect instance, so those
 * stay external. Koffi, the native module behind Hive's crash-released locks, stays external so its loader finds the
 * prebuilt binaries in the installed `koffi` dependency; everything else is bundled as before.
 */
const result = await Bun.build({
  entrypoints: ['src/index.ts', 'src/v2/plugin.ts', 'src/v2/client.ts'],
  outdir: 'dist',
  target: 'node',
  format: 'esm',
  packages: 'bundle',
  splitting: true,
  external: ['effect', 'effect/*', '@opencode/plugin', '@opencode/plugin/*', 'koffi'],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

for (const output of result.outputs) {
  console.log(`${output.path.replace(`${process.cwd()}/`, '')}  ${(output.size / 1024).toFixed(0)} KB`);
}
