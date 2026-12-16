import { readFileSync, writeFileSync } from 'fs';
import { get } from 'https';
import { basename } from 'path';
import semverSort from 'semver/functions/sort';

const outputFilename = 'index.json';
const mbedtlsHeaderPath = 'deps/LIEF/third-party/mbedtls/include/mbedtls/build_info.h';
const fetchTimeoutMs = 30_000;

type DependencyVersionMap = {
  [id: string]: string;
};

type NodeVersionMap = {
  [id: string]: DependencyVersionMap;
};

function mergeDataUnsorted(fileList: Array<string>): NodeVersionMap {
  let mergedJson: NodeVersionMap = {};
  for (const filename of fileList) {
    const baseFilename = basename(filename);
    console.log('Processing', baseFilename);
    const jsonData = JSON.parse(readFileSync(filename).toString());
    if (baseFilename === outputFilename) {
      mergedJson = {
        ...mergedJson,
        ...jsonData,
      };
    } else {
      const version = jsonData['node'];
      mergedJson[version] = jsonData;
    }
  }
  return mergedJson;
}

function sortObjectBySemver(input: NodeVersionMap): NodeVersionMap {
  const output: NodeVersionMap = {};
  for (const version of semverSort(Object.keys(input))) {
    output[version] = input[version];
  }
  return output;
}

function fetchText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve(body));
      // Without an error listener, a truncated response neither ends nor errors, leaving the promise unsettled.
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(fetchTimeoutMs, () => req.destroy(new Error(`Timed out fetching ${url}`)));
  });
}

// mbedtls is compiled into node via LIEF but is not reported in process.versions,
// so read it from the vendored header at the release tag instead.
async function fetchMbedtlsVersion(nodeVersion: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/nodejs/node/v${nodeVersion}/${mbedtlsHeaderPath}`;
  const header = await fetchText(url);
  const match = header.match(/#define\s+MBEDTLS_VERSION_STRING\s+"([^"]+)"/);
  if (!match) {
    throw new Error(`MBEDTLS_VERSION_STRING not found in ${url}`);
  }
  return match[1];
}

async function addMbedtlsVersions(data: NodeVersionMap): Promise<void> {
  for (const [nodeVersion, dependencies] of Object.entries(data)) {
    if (!dependencies.lief || dependencies.mbedtls) {
      continue;
    }
    try {
      dependencies.mbedtls = await fetchMbedtlsVersion(nodeVersion);
      console.log('Added mbedtls', dependencies.mbedtls, 'for', nodeVersion);
    } catch (error) {
      const { message, code } = error as NodeJS.ErrnoException;
      console.warn('Could not determine mbedtls version for', nodeVersion, '-', message || code);
    }
  }
}

async function main(fileList: Array<string>): Promise<void> {
  const unsortedData = mergeDataUnsorted(fileList);
  await addMbedtlsVersions(unsortedData);
  const sortedData = sortObjectBySemver(unsortedData);
  writeFileSync(outputFilename, JSON.stringify(sortedData, null, 2));
  console.log('Wrote', outputFilename);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exit(1);
});
