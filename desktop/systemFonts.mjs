import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

const listWindowsFonts = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName System.Drawing
  $language = [System.Windows.Markup.XmlLanguage]::GetLanguage([Globalization.CultureInfo]::CurrentUICulture.IetfLanguageTag)
  $english = [System.Windows.Markup.XmlLanguage]::GetLanguage('en-US')
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $fonts = foreach ($font in [Windows.Media.Fonts]::SystemFontFamilies) {
    $names = $font.FamilyNames
    $aliases = @($names.Values | Sort-Object -Unique)
    $name = if ($names.ContainsKey($language)) { $names[$language] } elseif ($names.ContainsKey($english)) { $names[$english] } else { $aliases[0] }
    if ($name -and $name.Length -le 64 -and $name -match '^[\p{L}\p{N}_ ()（）-]+$' -and $seen.Add($name)) {
      foreach ($alias in $aliases) { [void] $seen.Add($alias) }
      @{ name = $name; aliases = $aliases }
    }
  }
  # GDI+ additionally exposes independently selectable faces such as Arial Black.
  # Its 31-character names can be truncated, so prefer WPF's full family names at that boundary.
  $collection = [System.Drawing.Text.InstalledFontCollection]::new()
  try {
    $fonts += foreach ($family in $collection.Families) {
      $name = $family.Name
      if ($name.Length -lt 31 -and $name -match '^[\p{L}\p{N}_ ()（）-]+$' -and $seen.Add($name)) {
        @{ name = $name; aliases = @($name) }
      }
    }
  } finally { $collection.Dispose() }
  ConvertTo-Json -InputObject @($fonts) -Depth 3 -Compress
`;

let pending;
export async function systemFonts() {
  if (process.platform !== 'win32') return [];
  if (!pending) {
    const powershell = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    pending = promisify(execFile)(powershell, [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(listWindowsFonts, 'utf16le').toString('base64'),
    ], { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 })
      .then(({ stdout }) => JSON.parse(stdout))
      .finally(() => { pending = undefined; });
  }
  return pending;
}
