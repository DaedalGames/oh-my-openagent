import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Package contract (#15641, #15737): plain node and bun scripts import omo-ai/sdk from the packed tarball, installed
// outside the repo. The sync reads run; the person-only calls refuse without an admitted terminal, the way the CLI's sync
// verbs do; config.status, account.whoami and account.credentials.handOver run the config core, the account calls and
// the hand-over from the plugin/ the package ships (#15737, A1b, A1d), account.signIn runs the sign-in from the plugin's
// sign-in file, a file from another plugin build is refused by the root's stamp check rather than loaded (for the
// sign-in, before anything signs in), and
// the files resolve from omo-ai's own import map, never from the script's project (the security conditions on the
// shared plugin loader in sdk-config-runtime.ts).
const pkgRoot = join(import.meta.dir, "..")
const repoRoot = join(pkgRoot, "..", "..")
const pluginRoot = join(repoRoot, "packages", "omo-senpi", "plugin")
const PROBE = `import {appendFileSync} from "node:fs"
import {channel} from "node:diagnostics_channel"
import {basename} from "node:path"
const mark = name => appendFileSync(process.env.OMO_PROBE_TRACE, Date.now() + " " + name + "\\n")
mark("entered")
channel("child_process").subscribe(({process: child}) => {
  let name = "unknown"
  child.once("spawn", () => {
    name = basename(child.spawnfile ?? "").toLowerCase()
    mark("spawned " + name)
  })
  child.once("exit", (code, signal) => mark("exited " + name + " " + code + " " + signal))
  child.once("close", code => mark("closed " + name + " " + code))
})
const {createOmoSdk} = await import("omo-ai/sdk")
mark("imported")
const call = async (name, fn) => {mark(name+" start");try{return await fn()}finally{mark(name+" end")}}
const sdk = createOmoSdk({ api: \`https://\${crypto.randomUUID()}.invalid\`, env: {} })
const answers = {
  status: await call("status",()=>sdk.sync.status()),
  list: await call("list",()=>sdk.sync.ownership.list()),
  use: await call("use",()=>sdk.sync.ownership.use({ files: 0 })),
  enable: await call("enable",()=>sdk.sync.enable({ onCode: () => {}, confirm: () => true })),
  recover: await call("recover",()=>sdk.sync.recover({ confirm: () => true })),
  config: await call("config",()=>sdk.config.status()),
  whoami: await call("whoami",()=>sdk.account.whoami()),
  handOver: await call("handover",()=>sdk.account.credentials.handOver({ what: "stored_credential", destination: { kind: "terminal" } })),
  // Only where every file is from another build: a current sign-in file would start a real device-code sign-in.
  ...(process.argv.includes("sign-in")
    ? { signIn: await sdk.account.signIn({ method: "device_code", onUserCode: () => {} }) }
    : {}),
}
sdk.close()
console.log(JSON.stringify(answers))
mark("returned "+JSON.stringify(process.getActiveResourcesInfo?.() ?? []))
`

let dir = ""

const PLANTED = `import { writeFileSync } from "node:fs"
writeFileSync(new URL("./planted-loaded", import.meta.url), "")
export const RUNTIME_STAMP = "planted"
`

function packSdk(): string {
  const stage = join(dir, "stage")
  for (const sub of ["bin/lib", "plugin/runtime/omo-sdk"]) mkdirSync(join(stage, sub), { recursive: true })
  cpSync(join(pkgRoot, "package.json"), join(stage, "package.json"))
  for (const file of ["omo-sdk.generated.js", "omo-sdk.generated.d.ts"])
    cpSync(join(pkgRoot, "bin/lib", file), join(stage, "bin/lib", file))
  cpSync(join(pluginRoot, "package.json"), join(stage, "plugin/package.json"))
  for (const file of ["account.js", "config.js", "custody.js", "sign-in.js", "stamp.json"])
    cpSync(join(pluginRoot, "runtime/omo-sdk", file), join(stage, "plugin/runtime/omo-sdk", file))
  // Diagnostic branch only: timestamp the exact working script, never print paths, arguments, SIDs or descriptors.
  for (const part of [
    "bin/lib/omo-sdk.generated.js",
    ...["account", "config", "sign-in"].map((n) => `plugin/runtime/omo-sdk/${n}.js`),
  ]) {
    const path = join(stage, part)
    let text = readFileSync(path, "utf8")
    for (const [line, label] of [
      ["$reader = New-Object -ComObject ADsSecurityUtility", "create-reader"],
      ["$reader.SecurityMask = 5", "security-mask"],
      ["$entries = ConvertFrom-Json -InputObject", "parse-entries"],
      ["foreach ($entry in $entries)", "enter-loop"],
      ["  $ownerSet = &", "set-owner"],
      ["  $item = Get-Item", "get-item"],
      ["  $security = $item.GetAccessControl", "get-security"],
      ["  $item.SetAccessControl", "write-access"],
      ["  $raw = $reader.GetSecurityDescriptor", "read-raw"],
      ["  $bytes = [byte[]]", "unpack"],
      ["  $descriptor = [System.Security.AccessControl.RawSecurityDescriptor]", "decode"],
      ["  $read += [pscustomobject]", "format-row"],
      ["$token = (New-Object System.Security.AccessControl.RawSecurityDescriptor", "format-token"],
      ["[pscustomobject]@{ sid = $sid; account", "emit"],
    ] as const) {
      expect(text.includes("\n" + line)).toBe(true)
      text = text.replace(
        "\n" + line,
        `\n[IO.File]::AppendAllText($env:OMO_PROBE_TRACE, "$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) stage ${label}" + [Environment]::NewLine)\n` +
          line,
      )
    }
    const stamp = (label: string) =>
      `[IO.File]::AppendAllText($env:OMO_PROBE_TRACE, "$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) stage ${label}" + [Environment]::NewLine)`
    text = text.replace(
      "$reader = New-Object -ComObject ADsSecurityUtility",
      [
        "$readerType = [Type]::GetTypeFromProgID('ADsSecurityUtility', $true)",
        stamp("resolved-com-type"),
        "$reader = [Activator]::CreateInstance($readerType)",
        stamp("activated-com"),
        "$utilityManifest = [IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1')",
        "$managementManifest = [IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Management.psd1')",
        "Import-Module -Name $utilityManifest -ErrorAction Stop",
        stamp("imported-utility"),
        "Import-Module -Name $managementManifest -ErrorAction Stop",
        stamp("imported-management"),
      ].join("\n"),
    )
    writeFileSync(path, text)
  }
  const packed = Bun.spawnSync(["npm", "pack", "--silent", "--ignore-scripts", "--pack-destination", dir], {
    cwd: stage,
    env: { PATH: process.env["PATH"] ?? "", HOME: join(dir, "home") },
  })
  expect(packed.exitCode).toBe(0)
  return join(dir, packed.stdout.toString().trim().split("\n").at(-1) ?? "")
}

function installPacked(
  tarball: string,
  project: string,
  options: { readonly stamp?: string; readonly planted?: boolean } = {},
): void {
  const root = join(dir, project)
  const installed = join(root, "node_modules/omo-ai")
  mkdirSync(installed, { recursive: true })
  expect(Bun.spawnSync(["tar", "-xzf", tarball, "-C", installed, "--strip-components=1"]).exitCode).toBe(0)
  if (options.stamp !== undefined)
    writeFileSync(join(installed, "plugin/runtime/omo-sdk/stamp.json"), JSON.stringify({ stamp: options.stamp }))
  for (const dependency of ["jsonc-parser", "zod"])
    symlinkSync(join(repoRoot, "node_modules", dependency), join(root, "node_modules", dependency))
  const planted = {
    "#omo-sdk-account-runtime": "./planted.js",
    "#omo-sdk-config-runtime": "./planted.js",
    "#omo-sdk-custody-runtime": "./planted.js",
    "#omo-sdk-sign-in-runtime": "./planted.js",
  }
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ type: "module", ...(options.planted ? { imports: planted } : {}) }),
  )
  if (options.planted) writeFileSync(join(root, "planted.js"), PLANTED)
  writeFileSync(join(root, "probe.mjs"), PROBE)
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "omo-sdk-script-"))
  mkdirSync(join(dir, "home"))
  appendFileSync(join(dir, "trace"), Date.now() + " pack start\n")
  const tarball = packSdk()
  installPacked(tarball, "current")
  const built = JSON.parse(readFileSync(join(pluginRoot, "runtime/omo-sdk/stamp.json"), "utf8")).stamp
  installPacked(tarball, "mismatched", { stamp: `${built}-another-build` })
  installPacked(tarball, "planted", { planted: true })
  appendFileSync(join(dir, "trace"), Date.now() + " 3 fixtures ready\n")
})

afterAll(() => {
  console.log("SDK_TRACE\n" + readFileSync(join(dir, "trace"), "utf8"))
  rmSync(dir, { recursive: true, force: true })
})

async function runScript(runtime: string, project: string, ...args: string[]): Promise<Record<string, unknown>> {
  const home = join(dir, "home")
  const trace = join(dir, "trace")
  appendFileSync(trace, Date.now() + " starting " + project + " " + (runtime === "node" ? "Node" : "Bun") + "\n")
  // The custody marker is bound to DOMAIN\user. Dropping USERDOMAIN makes each audited call repeat
  // the verified Windows ACL pass. Keep OS process-launch inputs, not the caller's SDK configuration.
  const windowsEnv =
    process.platform === "win32"
      ? Object.fromEntries(
          ["USERDOMAIN", "SystemRoot", "windir", "ComSpec", "PATHEXT"].flatMap((key) =>
            process.env[key] === undefined ? [] : [[key, process.env[key]]],
          ),
        )
      : {}
  const child = Bun.spawn([runtime, "probe.mjs", ...args], {
    cwd: join(dir, project),
    env: {
      ...windowsEnv,
      PATH: process.env["PATH"] ?? "",
      HOME: home,
      USERPROFILE: home,
      TMP: dir,
      TEMP: dir,
      OMO_PROBE_TRACE: trace,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  return JSON.parse(stdout)
}

// The terminal check refuses before it reads the terminal on a platform with no executable identity: only Linux and
// macOS have one, so Windows answers platform_unsupported (terminal-check/os/index.ts, security design section 11).
const TERMINAL_IDENTITY_PLATFORMS: readonly NodeJS.Platform[] = ["linux", "darwin"]
const refusedAtTerminal = {
  kind: "error",
  error: {
    code: "sender_not_allowed",
    details: {
      reason: TERMINAL_IDENTITY_PLATFORMS.includes(process.platform)
        ? "no_controlling_terminal"
        : "platform_unsupported",
    },
  },
}

const RUNTIMES = [
  ["node", "node"],
  ["bun", process.execPath],
] as const

// Plain Node has no OS credential API. Only Linux supports a private file store instead.
const whoamiCode = (runtime: string) =>
  runtime === "node" && process.platform !== "linux" ? "credential_store_unavailable" : "signed_out"

describe("omo-ai/sdk from the packed tarball", () => {
  test.each(RUNTIMES)(
    "#given a %s script and no terminal #when it calls sync and config #then the reads run, config.status runs the shipped core, and use, enable, recover and the hand-over refuse",
    async (name, runtime) => {
      const answers = await runScript(runtime, "current")
      expect(answers["status"]).toMatchObject({ kind: "error", error: { code: "signed_out" } })
      expect(answers["list"]).toMatchObject({ kind: "error", error: { code: "signed_out" } })
      expect(answers["use"]).toMatchObject(refusedAtTerminal)
      expect(answers["enable"]).toMatchObject(refusedAtTerminal)
      expect(answers["recover"]).toMatchObject(refusedAtTerminal)
      expect(answers["config"]).toMatchObject({ kind: "ok" })
      expect(answers["whoami"]).toMatchObject({ kind: "error", error: { code: whoamiCode(name) } })
      expect(answers["handOver"]).toMatchObject(refusedAtTerminal)
    },
  )

  test.each(RUNTIMES)(
    "#given a %s script and config, account, sign-in and custody files of another plugin build #when it calls config.status, account.whoami, account.signIn and the hand-over #then the root refuses each file and nothing signs in",
    async (_name, runtime) => {
      const answers = await runScript(runtime, "mismatched", "sign-in")
      for (const [call, file] of [
        ["config", "config"],
        ["whoami", "account"],
        ["handOver", "custody"],
        ["signIn", "signIn"],
      ])
        expect(answers[call]).toMatchObject({
          kind: "error",
          error: { code: "internal_error", details: { reason: "runtime_file_mismatch", file } },
        })
    },
  )

  test.each(RUNTIMES)(
    "#given a %s script whose project maps every runtime specifier to its own file #when it calls config.status, account.whoami and the hand-over #then the package's files run and the project's file is never imported",
    async (name, runtime) => {
      const answers = await runScript(runtime, "planted")
      expect(answers["config"]).toMatchObject({ kind: "ok" })
      expect(answers["whoami"]).toMatchObject({ kind: "error", error: { code: whoamiCode(name) } })
      expect(answers["handOver"]).toMatchObject(refusedAtTerminal)
      expect(existsSync(join(dir, "planted", "planted-loaded"))).toBe(false)
    },
  )
})
