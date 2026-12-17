name: Payout
on:
  workflow_dispatch:
    inputs:
      cycle_id:
        description: 'Cycle identifier (genesis, cycle-1, ...)'
        required: true
        type: string
      expected_snapshot_block:
        description: 'Snapshot block number (must match the artifact)'
        required: true
        type: string
      snapshot_run_id:
        description: 'Snapshot workflow run ID to pull the CSV from'
        required: true
        type: string
      dry_run:
        description: 'Dry run (no transactions)'
        required: true
        type: boolean
        default: true

jobs:
  payout:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Download snapshot artifact
        uses: actions/download-artifact@v4
        with:
          name: snapshot-results
          path: .
          github-token: ${{ secrets.GITHUB_TOKEN }}
          run-id: ${{ github.event.inputs.snapshot_run_id }}

      - uses: actions/setup-node@v4
        with: { node-version: '20' }

      - run: npm install

      - name: Verify snapshot is not a dry run
        run: |
          node -e "
            const meta = require('./cycle-results.json');
            if (meta.dryRun) { console.error('Snapshot was a dry run. Refusing to pay.'); process.exit(1); }
            if (meta.cycleId !== '${{ github.event.inputs.cycle_id }}') {
              console.error('Cycle mismatch.'); process.exit(1);
            }
            if (meta.snapshotBlock !== ${{ github.event.inputs.expected_snapshot_block }}) {
              console.error('Snapshot block mismatch.'); process.exit(1);
            }
          "

      - name: Run payout
        env:
          RPC_URL: ${{ secrets.RPC_URL }}
          JACKPOT_PRIVATE_KEY: ${{ secrets.JACKPOT_PRIVATE_KEY }}
          CYCLE_ID: ${{ github.event.inputs.cycle_id }}
          EXPECTED_SNAPSHOT_BLOCK: ${{ github.event.inputs.expected_snapshot_block }}
          DRY_RUN: ${{ github.event.inputs.dry_run }}
        run: node payout.js

      - name: Commit ledger
        if: always()
        run: |
          git config user.name "github-actions"
          git config user.email "actions@github.com"
          git add payout-ledger.json || true
          git commit -m "payout ledger: ${{ github.event.inputs.cycle_id }}" || true
          git push || true
