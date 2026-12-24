"""重建逐小时负荷曲线（兆瓦）。真实的逐小时数据没有公开。
有公布数据支持的：每个基准年的全年最高负荷和全年电量；中电各季售电量（港灯套用）；
两家公司 2012 年每月最高负荷和最高负荷日 24 小时负荷（load_shape_2012.csv，政府 2013 年 12 月 11 日答复立法会附件 2）。
曲线 = 全年最高 × 当月最高比例 × 日内形状 × (1 − a × 当天降幅)
每月有一天降幅为 0，正好到当月最高。其余日子的降幅是假定的：基本 0.12，星期日加 0.08，星期六加 0.04，冷热波动加 0 至 0.08。
a 按季度求出，使各季电量比例和全年总电量严格满足。2024 年按 8,760 小时处理。
中电全年总电量 = 五座电厂公布的输出电量 + 内地输入。在 power/data 目录运行，会重写 load_profiles.csv。"""
import csv,datetime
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
S={}   # 2012 年：month 为每月最高负荷，hour 为最高负荷日逐小时负荷（01:00 指 0 时至 1 时）
for r in csv.DictReader(open('load_shape_2012.csv',encoding='utf8')): S.setdefault((r['company'],r['kind']),{})[int(r['index'])]=float(r['value'])
def ratio(c,kind,n): v=np.array([S[c,kind][i] for i in range(1,n+1)]); return v/v.max()
MONTH=np.repeat(range(12),[31,28,31,30,31,30,31,31,30,31,30,31]); QUARTER=MONTH//3
def drop(year,base=.12,sun=.08,sat=.04,wave=.08):   # 当天比当月最高低多少（乘 a 之前）
    doy=np.arange(1,366); dow=(datetime.date(year,1,1).weekday()+doy-1)%7
    w=.6*np.sin(2*np.pi*doy/9.3)+.4*np.sin(2*np.pi*doy/23.7)
    d=base+np.where(dow==6,sun,np.where(dow==5,sat,0.))+wave*(1-w)/2
    for k in range(12): s=np.flatnonzero(MONTH==k); d[s[d[s].argmin()]]=0.
    return d
def shape(c,year,energy,peak):
    q=np.array(Q[year]); q=q/q.sum(); d=drop(year); out=np.zeros((365,24)); a=[]
    top=peak*ratio(c,'month',12)[MONTH][:,None]*ratio(c,'hour',24)[None,:]   # 每天都到当月最高时
    for j in range(4):
        s=QUARTER==j; a.append((top[s].sum()-q[j]*energy*1e3)/(d[s][:,None]*top[s]).sum()); out[s]=top[s]*(1-a[j]*d[s])[:,None]
    return out.ravel(),a
def clp_fossil(y): return sum(g('CLP',p,y,'sent_out') for p in ('BPC','BPD','CPA','CPB','PB'))   # 公布的各厂输出电量
def total(c,y): return clp_fossil(y)+g('HK','ALL',y,'import_mainland')/3.6 if c=='CLP' else g('HKE','ALL',y,'sent_out')
YEARS={'CLP':(2021,2022,2023,2024,2025),'HKE':(2022,2023,2024,2025)}
if __name__=='__main__':
    cols={}
    for c,ys in YEARS.items():
        for y in ys:
            L,a=shape(c,y,total(c,y),g(c,'ALL',y,'peak_demand')); cols[f'{c}_{y}']=np.round(L,1)
            assert L.min()>0 and abs(L.max()-g(c,'ALL',y,'peak_demand'))<1e-6 and abs(L.sum()/1e3-total(c,y))<1e-6
            print(c,y,'a='+'/'.join('%.3f'%x for x in a),'total %.1f'%(cols[f'{c}_{y}'].sum()/1e3),'max',cols[f'{c}_{y}'].max(),'min/max %.2f'%(L.min()/L.max()),'h>95%%: %d'%(L>.95*L.max()).sum())
    with open('load_profiles.csv','w',newline='') as f:
        w=csv.writer(f); w.writerow(['hour']+list(cols)); 
        for h in range(8760): w.writerow([h]+[v[h] for v in cols.values()])
