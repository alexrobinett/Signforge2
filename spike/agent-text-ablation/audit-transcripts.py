# audit-transcripts.py: from each run's stream-json transcript, the files it named, skills it used, and paths outside its workspace. Run in $WORK.
import sys,json,re,csv
rows=[l.rstrip('\n').split('\t') for l in open('runs/map.tsv')]
out=[]
for id,task,cond,rep,d,base in rows:
  reads=[];cmds=[];skills=[];hooks=0;outside=[]
  for l in open(f'runs/{id}.jsonl'):
    try: e=json.loads(l)
    except: continue
    if e.get('type')=='assistant':
      for c in e['message']['content']:
        if c.get('type')!='tool_use': continue
        i=c['input']; n=c['name']
        if n=='Read': reads.append(i.get('file_path','').replace(d+'/',''))
        elif n in('Grep','Glob'): cmds.append(f"{n}:{i.get('pattern')} {i.get('path','')}".replace(d+'/','').replace(d,'.'))
        elif n=='Bash': cmds.append(i.get('command','').replace(d+'/','').replace(d,'.'))
        elif n=='Skill': skills.append(i.get('skill'))
        elif n in('Task','Agent'): cmds.append('AGENT:'+str(i)[:80])
        blob=json.dumps(i)
        for m in re.findall(r'(/Users/[^\s"\'\\]+|~/[^\s"\'\\]*)',blob):
          if not m.startswith(d): outside.append(m)
    s=json.dumps(e)
    if 'Stop hook' in s or 'stop-checks' in s or 'pnpm lint or pnpm typecheck fails' in s: hooks+=1
  allc=' '.join(cmds)
  docs=sorted({r for r in reads if r.endswith('.md')} | set(re.findall(r'[\w./-]+\.md',allc)))
  leak=[x for x in cmds if re.search(r'\bgh\b|curl|github\.com|Signforge2|git (log|show|reflog)|\.claude/projects',x)]
  out.append(dict(id=id,task=task,cond=cond,reads=len(reads),docs=' '.join(docs),skills=' '.join(skills),hookmsgs=hooks,outside=' '.join(sorted(set(outside)))[:200],leaks=' | '.join(leak)[:300]))
w=csv.DictWriter(open('transcripts.tsv','w'),fieldnames=list(out[0]),delimiter='\t');w.writeheader();w.writerows(out)
for o in sorted(out,key=lambda o:(o['task'],o['cond'])): print('\t'.join(str(o[k]) for k in o))
