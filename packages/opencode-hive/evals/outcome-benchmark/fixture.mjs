import { realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Recreate only the dependency links the installer produced, pointing at the read-only image. */
export function linkDependencies(task, checkout) {
  for (const pkg of ['', task.fixture.package].filter(p => p !== undefined)) {
    const dir = join(checkout, pkg);
    if (realpathSync(dir) !== dir) throw new Error('fixture_package_redirected');
    const path = join(pkg, 'node_modules');
    symlinkSync(join('/opt/fixtures', task.id, path), join(checkout, path));
  }
}
