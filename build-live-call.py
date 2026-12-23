#!/usr/bin/env python3
"""Build the Live Call Console page.

Inlines the SMS bot's VETTED objection lines (knowledge/kb.json `objections`
array — 77 lines, Troy-voiced) into live-call.template.html and writes
live-call.html — a single page ready to deploy with the dashboard.

    python3 build-live-call.py

Edit the lines in the bot's kb.json (and re-vet them there), re-run this,
re-deploy. Never edit the built live-call.html by hand — it gets overwritten.
The inlined copy is verified byte-identical to kb.json's array (see verify
step below); the page swaps the bot persona name for the human caller
(Troy/Irish) at render time and changes nothing else.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KB = Path('/home/hatch/workspace/playbook-system/custom-bot/knowledge/kb.json')
TEMPLATE = ROOT / 'live-call.template.html'
OUT = ROOT / 'live-call.html'
# Whole-token placeholder: the raw template stays valid JS (objections
# default to []) if ever served directly, instead of a SyntaxError.
PLACEHOLDER = '/*{{OBJECTIONS_JSON}}*/[]'

KNOWN_CATS = {'open', 'price', 'stall', 'third', 'compete', 'process', 'cond', 'situ'}
BANNED_NAMES = ('rick', 'zach', 'treasure coast')


def main() -> int:
    kb = json.loads(KB.read_text())
    objections = kb.get('objections')
    if not isinstance(objections, list):
        print('FAIL: kb.json has no objections array')
        return 1

    # --- vet the input (same bars as Ginn #3) ---
    errors = []
    if len(objections) != 77:
        errors.append(f'expected 77 vetted lines, got {len(objections)}')
    seen_ids = set()
    for i, o in enumerate(objections):
        tag = f'[{i}]'
        for key in ('id', 'cat', 'trigger', 'reply'):
            if not o.get(key):
                errors.append(f'{tag} missing {key}')
        if o.get('id') in seen_ids:
            errors.append(f"{tag} duplicate id {o.get('id')}")
        seen_ids.add(o.get('id'))
        if o.get('cat') not in KNOWN_CATS:
            errors.append(f"{tag} unknown cat {o.get('cat')!r}")
        low = (o.get('reply') or '').lower()
        for name in BANNED_NAMES:
            if name in low:
                errors.append(f"{tag} reply contains banned name {name!r}")
        if '$' in (o.get('reply') or ''):
            errors.append(f"{tag} reply contains a dollar figure")
    if errors:
        print('FAIL: objection vetting failed:')
        for e in errors:
            print('  -', e)
        return 1

    html = TEMPLATE.read_text()
    if PLACEHOLDER not in html:
        print(f'FAIL: placeholder {PLACEHOLDER} not in template')
        return 1
    injected = json.dumps(objections, ensure_ascii=False)
    OUT.write_text(html.replace(PLACEHOLDER, injected))
    print(f'OK: {len(objections)} vetted objection lines inlined into {OUT.name}')

    # --- verify: the inlined copy is byte-identical to kb.json's array ---
    built = OUT.read_text()
    start = built.index('window.LIVE_CALL_OBJECTIONS = ') + len('window.LIVE_CALL_OBJECTIONS = ')
    end = built.index(';</script>', start)
    inlined = built[start:end]
    if inlined != injected:
        print('FAIL: inlined JSON does not match kb.json array')
        return 1
    if json.loads(inlined) != objections:
        print('FAIL: inlined JSON does not parse back to the same array')
        return 1
    print('OK: inlined objections byte-identical to kb.json `objections` array')
    return 0


if __name__ == '__main__':
    sys.exit(main())
