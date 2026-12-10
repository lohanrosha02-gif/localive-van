"""Build the LocaLive road database from a regional OpenStreetMap PBF (python-osmium)."""
import argparse
import gzip
import json
import re
from pathlib import Path
from datetime import datetime
import osmium

BOUNDS = (-36.08, -7.38, -35.70, -7.10)
SPEED = {'motorway':85,'trunk':70,'primary':48,'secondary':38,'tertiary':32,
         'residential':24,'unclassified':26,'living_street':12,'service':12}
BLOCKED = {'no','private','agricultural','forestry','emergency','customers','delivery','destination'}
def usable(tags):
    access = next((tags[k] for k in ('motorcar','motor_vehicle','vehicle','access') if k in tags), '')
    return access not in BLOCKED and not any(k in tags for k in ('access:conditional','motor_vehicle:conditional','motorcar:conditional','oneway:conditional'))
def number(value):
    m = re.fullmatch(r'(\d+(?:[.,]\d+)?)\s*(?:km/h|m)?', value or '')
    return float(m.group(1).replace(',','.')) if m else None

class Roads(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.coords, self.nodes, self.ids, self.ways, self.names, self.turns = {}, [], {}, [], {}, []
        self.road_ids, self.barriers, self.addresses = {}, set(), []
    def node(self,n):
        lon,lat=n.location.lon,n.location.lat
        if not (BOUNDS[0]<=lon<=BOUNDS[2] and BOUNDS[1]<=lat<=BOUNDS[3]): return
        pt=[round(lon*100000),round(lat*100000)]
        self.coords[n.id]=pt
        tags=n.tags
        if ('barrier' in tags and tags.get('barrier') not in ('cattle_grid','entrance','toll_booth','border_control','height_restrictor','no') and tags.get('motor_vehicle')!='yes') or not usable(tags):
            self.barriers.add(n.id)
        if tags.get('addr:street') and tags.get('addr:housenumber'):
            self.addresses.append([tags['addr:street'],tags['addr:housenumber'],*pt])
    def way(self,w):
        tags=w.tags
        kind=tags.get('highway','')
        base=kind.removesuffix('_link')
        if base not in SPEED or not usable(tags) or tags.get('area')=='yes' or tags.get('service') in ('parking_aisle','driveway','emergency_access') or tags.get('ford')=='yes': return
        clearance=number(tags.get('maxheight'))
        if clearance and clearance<2.8: return
        chunks=[]; run=[]
        for ref in w.nodes:
            i=ref.ref
            if i not in self.coords or i in self.barriers:
                if len(run)>1: chunks.append(run)
                run=[]
            elif not run or run[-1]!=i: run.append(i)
        if len(run)>1: chunks.append(run)
        if not chunks: return
        wid=len(self.road_ids)
        self.road_ids[w.id]=wid
        one=tags.get('oneway:motor_vehicle',tags.get('oneway',''))
        if one in ('reversible','alternating'): return
        direction=-1 if one=='-1' else 1 if one in ('yes','true','1') or (one not in ('no','0','false') and (tags.get('junction') in ('roundabout','circular') or kind=='motorway')) else 0
        speed=min(number(tags.get('maxspeed')) or 90,SPEED[base])
        if kind.endswith('_link'): speed=min(30,speed)
        if tags.get('surface') in ('unpaved','dirt','gravel','earth','sand'): speed=min(14,speed)
        name=tags.get('name','')
        if name not in self.names: self.names[name]=len(self.names)
        for chunk in chunks:
            line=[]
            for i in chunk:
                if i not in self.ids:
                    self.ids[i]=len(self.nodes); self.nodes.append(self.coords[i])
                line.append(self.ids[i])
            self.ways.append([wid,direction,max(5,round(speed)),self.names[name],line,tags.get('junction') in ('roundabout','circular')])
    def relation(self,r):
        if r.tags.get('type')!='restriction' or 'motorcar' in r.tags.get('except','').split(';'): return
        rule=r.tags.get('restriction:motorcar',r.tags.get('restriction:motor_vehicle',r.tags.get('restriction','')))
        if not (rule.startswith('only_') or rule.startswith('no_')): return
        fr=[m.ref for m in r.members if m.role=='from' and m.type=='w' and m.ref in self.road_ids]
        to=[m.ref for m in r.members if m.role=='to' and m.type=='w' and m.ref in self.road_ids]
        via=[m for m in r.members if m.role=='via']
        if len(via)==1 and via[0].type=='n' and via[0].ref in self.ids:
            for a in fr:
                for b in to: self.turns.append([self.ids[via[0].ref],self.road_ids[a],self.road_ids[b],rule])
        elif via and all(m.type=='w' and m.ref in self.road_ids for m in via):
            for a in fr:
                for b in to: self.turns.append([None,self.road_ids[a],self.road_ids[b],rule,[self.road_ids[m.ref] for m in via]])
if __name__=='__main__':
    p = argparse.ArgumentParser()
    p.add_argument('pbf')
    p.add_argument('out')
    p.add_argument('--state', type=Path, help='Replication state for a PBF without a timestamp header')
    args = p.parse_args()
    source = osmium.io.Reader(args.pbf)
    timestamp = source.header().get('osmosis_replication_timestamp')
    source.close()
    if not timestamp and args.state:
        state = args.state.read_text(encoding='utf-8')
        match = re.search(r'^timestamp=(.+)$', state, re.MULTILINE)
        if match:
            timestamp = match.group(1).strip().replace(r'\:', ':')
    datetime.fromisoformat(timestamp)
    data=Roads(); data.apply_file(args.pbf)
    assert len(data.ways)>1000 and len(data.nodes)>5000
    out=dict(bounds=BOUNDS,timestamp=timestamp,nodes=data.nodes,ways=data.ways,names=list(data.names),turns=data.turns,addresses=data.addresses)
    Path(args.out).write_bytes(gzip.compress(json.dumps(out,ensure_ascii=False,separators=(',',':')).encode(),mtime=0))
    print(timestamp,len(data.nodes),'nodes',len(data.ways),'ways',len(data.turns),'restrictions',len(data.addresses),'addresses')
