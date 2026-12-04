# score.py: joins the automated grades with the reviewer's scores into scorecard.tsv and prints medians per task and condition.
# Reads $WORK (default $TMPDIR/agent-text-ablation): runs/map.tsv, labels.tsv, grades/<id>.txt, review/<task>/scores.tsv.
import os, statistics as st
W = os.environ.get('WORK') or os.path.join(os.environ['TMPDIR'], 'agent-text-ablation')
mp = {l.split('\t')[0]: l.split('\t') for l in open(f'{W}/runs/map.tsv').read().splitlines()}
lab = dict(l.split('\t') for l in open(f'{W}/labels.tsv').read().splitlines())
res = []
for task in ('places', 'race'):
    rows = open(f'{W}/review/{task}/scores.tsv').read().splitlines()
    head = rows[0].split('\t')
    for r in rows[1:]:
        f = dict(zip(head, r.split('\t')))
        id = lab[f['label']]
        g = {}
        for line in open(f'{W}/grades/{id}.txt').read().splitlines():
            g[line.split(' (')[0].split(' ', 1)[1]] = line.startswith('PASS')
        names = list(g)
        hidden = sum(3 for k in names[:2] if g[k]) + 2 * g['suite']
        total = hidden + g['lint'] + g['typecheck'] + g['committed'] + g['doc'] + int(f['total'])
        res.append((task, mp[id][2], id, f['label'], hidden, g['lint'] + g['typecheck'], int(g['committed']), int(g['doc']), int(f['total']), total))
res.sort()
with open(f'{W}/scorecard.tsv', 'w') as out:
    out.write('task\tcond\tid\tlabel\thidden\tchecks\tcommit\tdoc\treviewer\ttotal\n')
    out.writelines('\t'.join(map(str, r)) + '\n' for r in res)
for task in ('places', 'race'):
    for c in 'ABC':
        v = [r[-1] for r in res if r[0] == task and r[1] == c]
        print(task, c, v, 'median', st.median(v), 'spread', max(v) - min(v))
