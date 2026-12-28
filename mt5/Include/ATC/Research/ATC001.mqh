// Port of apps/api/src/mt5/atc001.ts, ATC-001/1.0.0.
// Fixed 121-bar window mirrors the online scanner (120 warm-up bars).
// Pure calculations: usable by the terminal and the native parity harness.
#ifndef ATC_RESEARCH_001
#define ATC_RESEARCH_001
#define ATC_WINDOW 121
#define ATC_EVENTS 243
struct ResearchBar
{
   long time;
   double open,high,low,close;
};
struct ResearchPivot
{
   long time,confirmed;
   double price;
};
struct ResearchEvent
{
   long time,left,right,confirmed,origin;
   string kind,context,band,reason;
   double rim,floor,depth;
};
struct ResearchCup
{
   ResearchEvent event;
   int index;
   double atr,bottom;
};
double ResearchMin(double a,double b) { return a<b?a:b; }
double ResearchMax(double a,double b) { return a>b?a:b; }
double ResearchAbs(double a) { return a<0?-a:a; }
int ResearchSign(double a) { return a<0?-1:(a>0?1:0); }

class ResearchScan
{
private:
   ResearchPivot highs[ATC_WINDOW],lows[ATC_WINDOW];
   ResearchCup cups[ATC_WINDOW],pending[ATC_WINDOW];
   int nh,nl,nc,np;
   void Record(ResearchEvent &e,string reason,long time)
   {
      if(time!=bars[n-1].time+300) return;
      if(count>=ATC_EVENTS) { overflow=true; return; }
      events[count]=e;
      events[count].time=time;
      events[count].reason=reason;
      count++;
   }
   void ResetEvent(ResearchEvent &e)
   {
      e.time=0; e.left=0; e.right=0; e.confirmed=0; e.origin=0;
      e.kind=""; e.context=""; e.band=""; e.reason="";
      e.rim=0; e.floor=0; e.depth=-1;
   }
   int Trend(bool high,long left)
   {
      double newest=0,older=0;
      int found=0,size=high?nh:nl;
      for(int k=size-1;k>=0;k--)
      {
         ResearchPivot p;
         if(high) p=highs[k]; else p=lows[k];
         if(p.confirmed>left || p.time<left-30*300) continue;
         if(found==0) newest=p.price; else { older=p.price; return ResearchSign(newest-older); }
         found++;
      }
      return 0;
   }
   int n;
public:
   ResearchBar bars[ATC_WINDOW];
   ResearchEvent events[ATC_EVENTS];
   int count;
   bool overflow;
   void Scan(int size)
   {
      count=0; overflow=false; n=size;
      if(n<=0 || n>ATC_WINDOW) { overflow=true; return; }
      nh=0; nl=0; nc=0; np=0;
      int start=0;
      for(int i=0;i<n;i++)
      {
         ResearchBar b=bars[i];
         long time=b.time+300;
         if(i>0 && b.time!=bars[i-1].time+300)
         {
            for(int k=0;k<nc;k++) Record(cups[k].event,"history gap",time);
            for(int k=0;k<np;k++) Record(pending[k].event,"history gap",time);
            start=i; nh=0; nl=0; nc=0; np=0;
         }
         if(i-start>=20)
         {
            ResearchEvent e; ResetEvent(e);
            e.kind="breakout20"; e.context="benchmark";
            e.rim=bars[i-20].high; e.floor=bars[i-20].low;
            for(int k=i-19;k<i;k++)
            { e.rim=ResearchMax(e.rim,bars[k].high); e.floor=ResearchMin(e.floor,bars[k].low); }
            if(b.close>e.rim) Record(e,"setup",time);
         }
         int keep=0;
         for(int k=0;k<np;k++)
         {
            ResearchCup c=pending[k];
            if(b.low<=c.event.rim+c.atr*0.1 && b.low>=c.event.rim-c.atr*0.1 && b.close>c.event.rim)
               Record(c.event,"setup",time);
            else if(i-c.index==6) Record(c.event,"missed retest",time);
            else { pending[keep]=c; keep++; }
         }
         np=keep;
         if(i-start>=4)
         {
            int j=i-2;
            ResearchBar r=bars[j];
            bool hi=true,lo=true;
            for(int k=j-2;k<=j+2;k++)
            {
               if(k==j) continue;
               if(bars[k].high>=r.high) hi=false;
               if(bars[k].low<=r.low) lo=false;
            }
            if(lo)
            { lows[nl].time=r.time; lows[nl].confirmed=time; lows[nl].price=r.low; nl++; }
            if(hi)
            {
               highs[nh].time=r.time; highs[nh].confirmed=time; highs[nh].price=r.high; nh++;
               if(j-start>=14)
               {
                  double atr=0;
                  for(int k=j-13;k<=j;k++)
                     atr+=ResearchMax(bars[k].high-bars[k].low,
                           ResearchMax(ResearchAbs(bars[k].high-bars[k-1].close),
                                       ResearchAbs(bars[k].low-bars[k-1].close)));
                  atr/=14;
                  int best=-1;
                  double distance=0;
                  for(int k=nh-1;k>=0;k--)
                  {
                     long delta=r.time-highs[k].time;
                     if(delta<12*300 || delta>60*300) continue;
                     double d=ResearchAbs(highs[k].price-r.high);
                     if(best<0 || d<distance) { best=k; distance=d; }
                  }
                  if(best>=0)
                  {
                     ResearchPivot left=highs[best];
                     int width=(int)((r.time-left.time)/300), first=j-width;
                     double rim=ResearchMax(left.price,r.high),bottom=bars[first].low;
                     int trough=0;
                     bool interior=false;
                     for(int k=first;k<=j;k++)
                     {
                        if(bars[k].low<bottom) { bottom=bars[k].low; trough=k-first; }
                        if(bars[k].high>rim) interior=true;
                     }
                     int base=0;
                     for(int k=first;k<=j;k++)
                        if(bars[k].close<=bottom+(rim-bottom)/4) base++;
                     ResearchCup c; ResetEvent(c.event);
                     c.index=j; c.atr=atr; c.bottom=bottom;
                     c.event.kind="breakout"; c.event.left=left.time;
                     c.event.right=r.time; c.event.confirmed=time;
                     int h=Trend(true,left.time),l=Trend(false,left.time);
                     c.event.context=h*l==1?(h>0?"continuation":"reversal"):"unclear";
                     c.event.rim=rim; c.event.floor=ResearchMin(bars[i-1].low,b.low);
                     string reason="";
                     if(r.high<=bottom || atr==0 || distance>0.25*atr) reason="rim mismatch";
                     else if(interior) reason="higher interior high";
                     else if(trough<width/4.0 || trough>3*width/4.0) reason="off-centre trough";
                     else if(base<3) reason="insufficient base";
                     if(reason!="") Record(c.event,reason,time);
                     else { Record(c.event,"cup confirmed",time); cups[nc]=c; nc++; }
                  }
               }
            }
         }
         keep=0;
         for(int k=0;k<nc;k++)
         {
            ResearchCup c=cups[k];
            int length=i-c.index-1;
            double rise=bars[c.index].high-c.bottom;
            c.event.depth=(bars[c.index].high-c.event.floor)/rise;
            if(c.event.depth>0.6) Record(c.event,"handle too deep",time);
            else if(length>=2 && b.close>c.event.rim)
            {
               if(c.event.depth<0.2) Record(c.event,"handle too shallow",time);
               else
               {
                  c.event.band=c.event.depth<=0.33?"20-33%":(c.event.depth<=0.5?"33-50%":"50-60%");
                  Record(c.event,"setup",time);
                  c.event.kind="retest"; c.index=i; c.event.origin=time;
                  pending[np]=c; np++;
               }
            }
            else if(length>=12) Record(c.event,"handle expired",time);
            else
            {
               c.event.floor=ResearchMin(c.event.floor,b.low);
               c.event.depth=(bars[c.index].high-c.event.floor)/rise;
               if(c.event.depth>0.6) Record(c.event,"handle too deep",time);
               else { cups[keep]=c; keep++; }
            }
         }
         nc=keep;
      }
   }
};
#endif
