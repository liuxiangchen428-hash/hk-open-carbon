"""生成假定的逐小时负荷曲线（兆瓦）。真实逐小时数据没有公开。
形状 = 季节（中电各季售电量，港灯套用）× [1 + 0.75×(日内形状 − 平均) + 周末修正] × [1 + b×冷热天波动]
b 由"全年最高值 = 公布的最高需求"求出；各季电量比例和全年总电量严格满足。2024 年按 8,760 小时处理。
中电全年总电量 = 五座电厂公布的输出电量 + 内地输入。在 power/data 目录运行，会重写 load_profiles.csv。"""
import csv,sys
import numpy as np
D={}
for r in csv.DictReader(open('power_data.csv',encoding='utf8')):
    D[(r['company'],r['plant'],r['year'],r['period'],r['item'])]=float(r['value']) if r['value'] else None
def g(c,p,y,i,per=''): return D[(c,p,str(y),per,i)]
from pathlib import Path
QF=next(p for p in (Path('../../data/benchmarks/clp-sales-by-segment.csv'),Path('../hk-open-carbon/data/benchmarks/clp-sales-by-segment.csv'),Path('clp-sales-by-segment.csv')) if p.exists())   # 平台已有的中电各季售电量
Q={}
for r in csv.DictReader(open(QF,encoding='utf8')):
    if r['segment']=='local_total': y,q=r['quarter'].split('-Q'); Q.setdefault(int(y),[0]*4)[int(q)-1]=float(r['sales_gwh'])
DAY=np.array([.72,.68,.65,.64,.64,.66,.73,.84,.96,1.06,1.12,1.15,1.14,1.16,1.17,1.17,1.16,1.15,1.14,1.11,1.06,1.00,.91,.80])
def shape(year,total,peak,amp=.75,p1=9.3,p2=23.7):
    q=np.array(Q[year]); q=q/q.sum(); days=np.array([90,91,92,92]); lev=q/days; cen=np.array([45.5,136,227.5,319.5])
    doy=np.repeat(np.arange(1,366),24); hr=np.tile(np.arange(24),365); qi=np.searchsorted(np.cumsum(days),doy)
    import datetime; dow=(datetime.date(year,1,1).weekday()+doy-1)%7
    sea=np.interp(doy,np.concatenate([cen-365,cen,cen+365]),np.tile(lev,3))
    wk=np.where(dow==6,-.10,np.where(dow==5,-.04,.02))
    base=sea*(1+amp*(DAY[hr]-DAY.mean())+wk); w=.6*np.sin(2*np.pi*doy/p1)+.4*np.sin(2*np.pi*doy/p2)
    def b(k):
        s=base*(1+k*w)
        for j in range(4): m=qi==j; s[m]*=q[j]/s[m].sum()
        return s*total*1e3
    lo,hi=0,.95
    for _ in range(80):
        m=(lo+hi)/2
        lo,hi=(m,hi) if b(m).max()<peak else (lo,m)
    return b(lo),lo
def clp_fossil(y): return sum(g('CLP',p,y,'sent_out') for p in ('BPC','BPD','CPA','CPB','PB'))   # 公布的各厂输出电量
def total(c,y): return clp_fossil(y)+g('HK','ALL',y,'import_mainland')/3.6 if c=='CLP' else g('HKE','ALL',y,'sent_out')
YEARS={'CLP':(2021,2022,2023,2024,2025),'HKE':(2022,2023,2024,2025)}
if __name__=='__main__':
    cols={}
    for c,ys in YEARS.items():
        for y in ys:
            L,b=shape(y,total(c,y),g(c,'ALL',y,'peak_demand')); cols[f'{c}_{y}']=np.round(L,1)
            print(c,y,'b=%.3f'%b,'total %.1f'%(cols[f'{c}_{y}'].sum()/1e3),'max',cols[f'{c}_{y}'].max(),'min/max %.2f'%(L.min()/L.max()),'h>95%%: %d'%(L>.95*L.max()).sum())
    with open('load_profiles.csv','w',newline='') as f:
        w=csv.writer(f); w.writerow(['hour']+list(cols)); 
        for h in range(8760): w.writerow([h]+[v[h] for v in cols.values()])
