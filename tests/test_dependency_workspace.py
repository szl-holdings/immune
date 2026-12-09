"""Dependency-free lint for this repository's reviewed Dependabot layout.

This checks the explicitly supported block layout; it is not a general YAML
parser or a claim that Dependabot has already generated a correct future lock.
The actual frozen install remains the dependency-graph acceptance gate.
"""
from pathlib import Path
import json
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]


def npm_update_directories(text: str) -> list[str]:
    blocks = re.findall(r'(?ms)^  - package-ecosystem:.*?(?=^  - package-ecosystem:|\Z)', text)
    if not blocks:
        raise ValueError('Unsupported Dependabot layout; review the workspace lint with the configuration')
    directories = []
    for block in blocks:
        ecosystem = re.match(r'^  - package-ecosystem:\s*[\"\']?([a-z-]+)[\"\']?\s*(?:#.*)?$', block.splitlines()[0])
        if ecosystem is None:
            raise ValueError('Unsupported ecosystem declaration')
        if ecosystem.group(1) != 'npm':
            continue
        values = re.findall(r'(?m)^    directory:\s*[\"\']?(/[^\"\'\s#]*)[\"\']?\s*(?:#.*)?$', block)
        if len(values) != 1 or re.search(r'(?m)^    directories:', block):
            raise ValueError('npm must have one explicit shared-workspace directory')
        directories.extend(values)
    if directories != ['/']:
        raise ValueError('npm updates must target the single root-owned pnpm workspace')
    return directories



def require_vite_lock_version(lock: str, expected: str) -> None:
    """Reject absent, stale or mixed Vite package/snapshot identities."""
    for section in ("packages", "snapshots"):
        block = re.search(r"(?ms)^" + section + r":\s*\n(.*?)(?=^\S|\Z)", lock)
        if block is None:
            raise AssertionError("Missing lock section: " + section)
        versions = set(re.findall(r"(?m)^  vite@([^:\s(]+)(?:\([^:\n]*\))?:\s*$", block.group(1)))
        if versions != {expected}:
            raise AssertionError(f"{section} Vite resolution mismatch: {sorted(versions)} != {[expected]}")

class DependencyWorkspaceContract(unittest.TestCase):
    def test_current_updater_targets_the_shared_workspace(self):
        text = (ROOT / '.github/dependabot.yml').read_text(encoding='utf-8')
        self.assertEqual(npm_update_directories(text), ['/'])

    def test_old_frontend_only_configuration_is_rejected(self):
        with self.assertRaises(ValueError):
            npm_update_directories('updates:\n  - package-ecosystem: "npm"\n    directory: "/frontend"\n')

    def test_overlapping_root_and_frontend_updaters_are_rejected(self):
        with self.assertRaises(ValueError):
            npm_update_directories('updates:\n  - package-ecosystem: "npm"\n    directory: "/"\n  - package-ecosystem: "npm"\n    directory: "/frontend"\n')

    def test_missing_or_ambiguous_workspace_scope_is_rejected(self):
        for text in ('updates: []', 'updates:\n  - package-ecosystem: "npm"\n',
                     'updates:\n  - package-ecosystem: "npm"\n    directories: ["/"]\n'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                npm_update_directories(text)

    def test_root_retains_the_shared_lock_and_frontend_importer(self):
        self.assertTrue((ROOT / 'package.json').is_file())
        self.assertTrue((ROOT / 'frontend/package.json').is_file())
        workspace = (ROOT / 'pnpm-workspace.yaml').read_text(encoding='utf-8')
        lock = (ROOT / 'pnpm-lock.yaml').read_text(encoding='utf-8')
        self.assertRegex(workspace, r'(?m)^\s*- frontend\s*$')
        self.assertRegex(lock, r'(?m)^  frontend:\s*$')
        self.assertFalse((ROOT / 'frontend/pnpm-lock.yaml').exists(), 'Do not introduce a competing workspace lock')

    def test_native_ci_retains_frozen_dependency_installation(self):
        workflow = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        self.assertIn('pnpm install --frozen-lockfile', workflow)
        self.assertNotIn('--no-frozen-lockfile', workflow)

    def test_vite_override_tracks_both_declared_build_dependencies(self):
        versions = [
            json.loads((ROOT / manifest).read_text(encoding='utf-8'))['devDependencies']['vite']
            for manifest in ('package.json', 'frontend/package.json')
        ]
        self.assertEqual(versions[0], versions[1], 'Both build entry points must request the same Vite')
        self.assertRegex(versions[0], r'^\d+\.\d+\.\d+$', 'Retain an exact reviewed Vite version')
        workspace = (ROOT / 'pnpm-workspace.yaml').read_text(encoding='utf-8')
        self.assertEqual(
            re.findall(r'(?m)^  vite:\s*(\S+)\s*$', workspace),
            [versions[0]],
            'A stale workspace override silently defeats a declared Vite upgrade',
        )


    def test_vite_lock_tracks_declared_build_version(self):
        declared = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['devDependencies']['vite']
        require_vite_lock_version((ROOT / 'pnpm-lock.yaml').read_text(encoding='utf-8'), declared)

    def test_vite_lock_rejects_stale_mixed_or_missing_resolution(self):
        good = 'packages:\n  vite@8.4.0:\n    resolution: {}\nsnapshots:\n  vite@8.4.0(peer@1.0.0):\n    dependencies: {}\n'
        require_vite_lock_version(good, '8.4.0')
        for broken in (
            good.replace('vite@8.4.0', 'vite@8.3.8', 1),
            good.replace('snapshots:', '  vite@8.3.8:\n    resolution: {}\nsnapshots:'),
            good.split('snapshots:')[0],
        ):
            with self.subTest(lock=broken), self.assertRaises(AssertionError):
                require_vite_lock_version(broken, '8.4.0')

    def test_esbuild_override_tracks_the_declared_bundler(self):
        # The override forces one esbuild for the root bundler, tsx and Vite's
        # peer. If it lags package.json, pnpm keeps the old binary and the
        # npm Dependabot job fails with NoChangeError on every run.
        declared = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['devDependencies']['esbuild']
        self.assertRegex(declared, r'^\d+\.\d+\.\d+$', 'Retain an exact reviewed esbuild version')
        workspace = (ROOT / 'pnpm-workspace.yaml').read_text(encoding='utf-8')
        overrides = re.search(r'(?ms)^overrides:\s*\n(.*?)(?=^\S|\Z)', workspace)
        self.assertIsNotNone(overrides, 'The shared workspace must declare its overrides block')
        self.assertEqual(
            re.findall(r'(?m)^  esbuild:\s*(\S+)\s*$', overrides.group(1)),
            [declared],
            'A stale workspace override silently defeats a declared esbuild upgrade',
        )
        lock = (ROOT / 'pnpm-lock.yaml').read_text(encoding='utf-8')
        # Lockfile v9 lists each resolution under both packages: and snapshots:.
        self.assertEqual(
            set(re.findall(r'(?m)^  esbuild@(\S+?):\s*$', lock)),
            {declared},
            'The frozen lock must resolve exactly the declared esbuild',
        )


if __name__ == '__main__':
    unittest.main()
