// File access stays here. The returned snapshot can be serialised for a Worker.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { validateRepo } from '../../scripts/lib/validate.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const readYaml = (path) => yaml.load(read(path), { schema: yaml.CORE_SCHEMA });

export function loadData() {
  const factorsDir = join(root, 'data/factors');
  const { errors, factors } = validateRepo({
    factorsDir,
    schemaDir: join(root, 'schema'),
    registryPath: join(root, 'sources/registry.csv'),
    inventoryDir: join(root, 'data/inventory'),
    currentYear: -Infinity, // Disable clock-based staleness warnings for this snapshot.
  });
  if (errors.length) throw new Error(errors.join('\n'));

  const records = factors.map(({ _file, ...f }) => {
    const raw = readFileSync(join(factorsDir, _file), 'utf8');
    const value_text = raw.match(/^value:[ \t]*(\S+)[ \t]*(?:#.*)?$/m)?.[1];
    if (Number(value_text) !== f.value) throw new Error(`Cannot verify value in ${_file}`);
    return { ...f, value_text };
  });
  const { status, updated, tariffs } = readYaml('data/tariffs/tariffs.yaml');
  const { districts } = JSON.parse(read('data/map/hk-districts.json'));
  const { supply_areas } = readYaml('data/map/map.yaml');
  return {
    factors: records, tariffs, tariff_status: status, tariff_updated: updated,
    districts: districts.map(({ code, zh, en }) => ({ code, zh, en })),
    supply_areas, places: readYaml('agent/tools/places.yaml'),
  };
}
