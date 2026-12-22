<#
.SYNOPSIS
Pusta iCal mutacije faze 4i na CI, jednu po jednu (docs/reports/2026-12-23-ical-mutacije.md).

.DESCRIPTION
Za svaki ID iz liste: grana mut/4i-<id> iz trenutnog HEAD-a, `node scripts/apply-mutation-4i.mjs <id>`,
commit, push i `gh workflow run ci.yml --ref mut/4i-<id>`; pauza izmedju ID-ova. Nema pollinga: id run-ova
se cita jednim `gh run list` na kraju (ili kasnije sa -ResolveOnly) i upisuje u datoteku. Nista se ne
spaja i ne brise na serveru; grane mut/4i-* se brisu rucno posle citanja rezultata.

Datoteka (TSV, samo se dopisuje): vreme, tip (DISPATCHED, RUN, SKIP, FAILED, DRYRUN), id, grana, sha, napomena.
Pad na CI-ju je ocekivani ishod: dokaz je da pada test imenovan u tabeli atribucije, u koraku `pnpm test`.

Uslovi: ciste radno stablo, remote origin je AldinAga/Hotelski-System-Claude, gh prijavljen.
MB1 i MB3 trebaju P1 (izvoz ukljucen): skripta ga primeni u zasebnom commit-u na istoj grani. Bazna linija je
poseban run sa ID-om P1.

.EXAMPLE
powershell -File scripts\run-mutations-4i.ps1 -Ids M36,M37,M38,M39,M44,M49,M50,M51,M53,M56

.EXAMPLE
powershell -File scripts\run-mutations-4i.ps1 -Ids M36 -DryRun      # grana i commit lokalno, bez push-a i gh

.EXAMPLE
powershell -File scripts\run-mutations-4i.ps1 -Ids M36,M37 -ResolveOnly   # samo upisi id-ove run-ova
#>
param(
  [Parameter(Mandatory = $true)][string[]]$Ids,
  [string]$OutFile = '',
  [int]$PauseSeconds = 2,
  [int]$Max = 10,
  [string]$BranchTag = '',   # npr. '-b' daje mut/4i-b-M36, kad grana mut/4i-M36 vec postoji sa starog osnova
  [switch]$DryRun,
  [switch]$ResolveOnly
)

$ErrorActionPreference = 'Stop'

$Repo = 'AldinAga/Hotelski-System-Claude'
$Workflow = 'ci.yml'

# "M36,M37" kroz -File stize kao jedan string.
$Ids = @($Ids | ForEach-Object { $_ -split '[,\s]+' } | Where-Object { $_ } | ForEach-Object { $_.ToUpper() })
foreach ($id in $Ids) {
  if ($id -notmatch '^(M[1-9][0-9]?|MB[1-4]|P1)$') { throw "Neispravan id: $id" }
}
if (($Ids | Select-Object -Unique).Count -ne $Ids.Count) { throw 'ID se ponavlja u listi.' }
if ($Ids.Count -gt $Max) { throw "Vise od $Max id-ova odjednom ($($Ids.Count)); podigni -Max samo svesno." }

$root = (& git -C $PSScriptRoot rev-parse --show-toplevel)
if ($LASTEXITCODE -ne 0) { throw 'Nije git repo.' }
Set-Location $root
if (-not $OutFile) { $OutFile = Join-Path (Split-Path $root -Parent) 'mutation-runs-4i.tsv' }
$full = [IO.Path]::GetFullPath($OutFile)
if ($full.StartsWith([IO.Path]::GetFullPath($root), [StringComparison]::OrdinalIgnoreCase)) {
  throw 'OutFile mora biti van repoa (inace radno stablo nije cisto za sledeci ID).'
}

function Invoke-Native {
  param([string]$Exe, [string[]]$Arguments)
  & $Exe @Arguments | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$Exe $($Arguments -join ' ') (izlaz $LASTEXITCODE)" }
}

function Test-Native {
  param([string]$Exe, [string[]]$Arguments)
  & $Exe @Arguments | Out-Null
  return ($LASTEXITCODE -eq 0)
}

function Write-Row {
  param([string]$Type, [string]$Id, [string]$Branch, [string]$Sha, [string]$Note)
  $line = ((Get-Date).ToString('s'), $Type, $Id, $Branch, $Sha, $Note) -join "`t"
  Add-Content -Path $full -Value $line -Encoding UTF8
  Write-Host $line
}

$dispatched = @()

if (-not $ResolveOnly) {
  $remote = (& git remote get-url origin)
  if ($remote -notmatch [regex]::Escape($Repo)) { throw "origin nije $Repo ($remote)" }
  if (-not $DryRun) {
    Invoke-Native 'gh' @('auth', 'status')
  }
  if (@(& git status --porcelain).Count -ne 0) { throw 'Radno stablo nije cisto.' }
  Invoke-Native 'node' @('scripts/apply-mutation-4i.mjs', '--check')

  $startSha = (& git rev-parse HEAD)
  $startBranch = (& git rev-parse --abbrev-ref HEAD)

  foreach ($id in $Ids) {
    $branch = "mut/4i$BranchTag-$id"
    $sha = ''
    $onBranch = $false
    try {
      if (Test-Native 'git' @('show-ref', '--verify', '--quiet', "refs/heads/$branch")) {
        Write-Row 'SKIP' $id $branch '' 'lokalna grana vec postoji'
        continue
      }
      if (Test-Native 'git' @('ls-remote', '--exit-code', '--heads', 'origin', $branch)) {
        Write-Row 'SKIP' $id $branch '' 'grana vec postoji na originu'
        continue
      }

      Invoke-Native 'git' @('switch', '-c', $branch, $startSha)
      $onBranch = $true

      if ($id -eq 'MB1' -or $id -eq 'MB3') {
        Invoke-Native 'node' @('scripts/apply-mutation-4i.mjs', 'P1')
        Invoke-Native 'git' @('add', '-u')
        Invoke-Native 'git' @('commit', '-m', "P1: izvoz ukljucen za $id (priprema, nije mutacija)")
      }

      Invoke-Native 'node' @('scripts/apply-mutation-4i.mjs', $id)
      if (@(& git status --porcelain).Count -eq 0) { throw 'mutacija nije promenila nijedan fajl' }
      Invoke-Native 'git' @('add', '-u')
      Invoke-Native 'git' @('commit', '-m', "Mutation $id for the iCal proof run (CI only, do not merge)")
      $sha = (& git rev-parse HEAD)

      if ($DryRun) {
        Write-Row 'DRYRUN' $id $branch $sha 'commit lokalno, bez push-a i gh'
      }
      else {
        Invoke-Native 'git' @('push', '-u', 'origin', $branch)
        Invoke-Native 'gh' @('workflow', 'run', $Workflow, '--ref', $branch, '-R', $Repo)
        Write-Row 'DISPATCHED' $id $branch $sha ''
        $dispatched += $id
        Start-Sleep -Seconds $PauseSeconds
      }
    }
    catch {
      Write-Row 'FAILED' $id $branch $sha $_.Exception.Message
    }
    finally {
      if ($onBranch) {
        # Samo na bacackoj grani mut/4i-*: ostatak mutacije (i staged) se odbacuje pre povratka.
        if (@(& git status --porcelain).Count -ne 0) { & git reset --hard HEAD | Out-Null }
        if ($startBranch -eq 'HEAD') { & git switch --detach $startSha | Out-Null } else { & git switch $startBranch | Out-Null }
        & git branch -D $branch | Out-Null # grana ostaje na originu; lokalna kopija ne treba
      }
    }
  }
}
else {
  $dispatched = $Ids
}

# Jedan poziv, bez ponavljanja: run koji GitHub jos nije napravio ostaje bez id-a (pokrenuti ponovo sa -ResolveOnly).
if ($dispatched.Count -gt 0) {
  $json = & gh run list -R $Repo --workflow $Workflow --event workflow_dispatch --limit 100 --json databaseId,headBranch,headSha,createdAt
  if ($LASTEXITCODE -ne 0) { throw 'gh run list nije uspeo' }
  # PowerShell 5.1 vraca JSON niz kao jedan objekat; ForEach-Object ga razvija u pojedinacne run-ove.
  $runs = @(($json -join "`n") | ConvertFrom-Json | ForEach-Object { $_ })
  foreach ($id in $dispatched) {
    $branch = "mut/4i$BranchTag-$id"
    $hit = @($runs | Where-Object { $_.headBranch -eq $branch } | Sort-Object createdAt -Descending | Select-Object -First 1)
    if ($hit.Count -eq 1) { Write-Row 'RUN' $id $branch $hit[0].headSha ([string]$hit[0].databaseId) }
    else { Write-Row 'RUN' $id $branch '' '? (run jos ne postoji; ponovi sa -ResolveOnly)' }
  }
}

Write-Host "Zapis: $full"
