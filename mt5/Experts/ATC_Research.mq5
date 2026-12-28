#property strict
#property version "1.01"
#property description "ATC-001/1.0.0 tester-only signal research; no broker orders"
#include <ATC/Research/ATC001.mqh>

input string ExpectedSymbol="XAUUSD";
input int BrokerUtcOffsetMinutes=999;
input datetime OffsetValidFrom=0;
input datetime OffsetValidUntil=0;
input bool ExportResearchTicks=false;
input int MaxResearchTicks=5000000;

ResearchScan scanner;
int barCount=0,barFile=INVALID_HANDLE,eventFile=INVALID_HANDLE;
int tickFile=INVALID_HANDLE,runFile=INVALID_HANDLE;
long totalTicks=0,totalBars=0,totalEvents=0;
datetime seen=0;
bool failed=false;

void Fail(string message)
{
   failed=true;
   Print("ATC Research stopped: ",message);
   ExpertRemove();
}
int OnInit()
{
   // Do not attach this EA to a real or demo live chart.
   if(!MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION) ||
      _Period!=PERIOD_M5 || _Symbol!=ExpectedSymbol ||
      SymbolInfoInteger(_Symbol,SYMBOL_CHART_MODE)!=SYMBOL_CHART_MODE_BID ||
      BrokerUtcOffsetMinutes < -840 || BrokerUtcOffsetMinutes > 840 ||
      OffsetValidFrom<=0 || OffsetValidUntil<=OffsetValidFrom ||
      MaxResearchTicks<1 || MaxResearchTicks>10000000)
   {
      Print("ATC Research requires single M5 bid-chart tester run, exact symbol and verified offset bounds");
      return INIT_PARAMETERS_INCORRECT;
   }
   barFile=FileOpen("ATC-Research-bars.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   eventFile=FileOpen("ATC-Research-events.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   runFile=FileOpen("ATC-Research-run.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   if(ExportResearchTicks)
      tickFile=FileOpen("ATC-Research-ticks.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   if(barFile==INVALID_HANDLE || eventFile==INVALID_HANDLE || runFile==INVALID_HANDLE ||
      (ExportResearchTicks && tickFile==INVALID_HANDLE)) { failed=true; return INIT_FAILED; }
   if(FileWrite(runFile,"version","symbol","offset_minutes","offset_from","offset_until","tick_size","ticks","bars","events","failed","reason","export_ticks","terminal_build")==0 ||
      (ExportResearchTicks && FileWrite(tickFile,"time_msc","bid","ask")==0))
   { failed=true; return INIT_FAILED; }
   FileWrite(barFile,"time","open","high","low","close","tick_time_msc","bid","ask","adjacent");
   FileWrite(eventFile,"time","kind","reason","left","right","confirmed","origin","context","rim","floor","depth","band");
   Print("ATC-001/1.0.0 research | ",_Symbol," | M5 | offset ",BrokerUtcOffsetMinutes,
         " | ",OffsetValidFrom," through ",OffsetValidUntil," | no orders; news eligibility not evaluated");
   return INIT_SUCCEEDED;
}
void OnTick()
{
   if(failed) return;
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol,tick)) { Fail("tick unavailable"); return; }
   if(ExportResearchTicks && tick.time_msc>=(long)OffsetValidFrom*1000 &&
      tick.time_msc<(long)OffsetValidUntil*1000)
   {
      if(totalTicks>=MaxResearchTicks || tick.bid<=0 || tick.ask<tick.bid ||
         FileWrite(tickFile,tick.time_msc-(long)BrokerUtcOffsetMinutes*60000,
                   DoubleToString(tick.bid,_Digits),DoubleToString(tick.ask,_Digits))==0)
      { Fail("tick export invalid or limit reached"); return; }
      totalTicks++;
   }
   datetime current=iTime(_Symbol,PERIOD_M5,0);
   if(current==0 || current==seen) return;
   MqlRates closed[1];
   if(CopyRates(_Symbol,PERIOD_M5,1,1,closed)!=1) return;
   seen=current;
   if(closed[0].time<OffsetValidFrom || closed[0].time+300>OffsetValidUntil ||
      current>=OffsetValidUntil) return;
   if(barCount==ATC_WINDOW)
   {
      for(int k=1;k<barCount;k++) scanner.bars[k-1]=scanner.bars[k];
      barCount--;
   }
   ResearchBar b;
   b.time=(long)closed[0].time-BrokerUtcOffsetMinutes*60;
   b.open=closed[0].open; b.high=closed[0].high; b.low=closed[0].low; b.close=closed[0].close;
   if(barCount>0 && b.time<=scanner.bars[barCount-1].time) { Fail("non-monotone closed bars"); return; }
   scanner.bars[barCount]=b; barCount++;
   scanner.Scan(barCount);
   if(scanner.overflow) { Fail("detector capacity exceeded"); return; }
   if(FileWrite(barFile,b.time,DoubleToString(b.open,_Digits),DoubleToString(b.high,_Digits),
      DoubleToString(b.low,_Digits),DoubleToString(b.close,_Digits),
      tick.time_msc-(long)BrokerUtcOffsetMinutes*60000,
      DoubleToString(tick.bid,_Digits),DoubleToString(tick.ask,_Digits),
      current==closed[0].time+300?1:0)==0)
   { Fail("bar export failed"); return; }
   totalBars++;
   for(int k=0;k<scanner.count;k++)
   {
      ResearchEvent e=scanner.events[k];
      if(FileWrite(eventFile,e.time,e.kind,e.reason,e.left,e.right,e.confirmed,e.origin,
         e.context,DoubleToString(e.rim,16),DoubleToString(e.floor,16),
         DoubleToString(e.depth,16),e.band)==0)
      { Fail("event export failed"); return; }
      totalEvents++;
   }
   FileFlush(barFile); FileFlush(eventFile);
   if(tickFile!=INVALID_HANDLE) FileFlush(tickFile);
}
void OnDeinit(const int reason)
{
   if(tickFile!=INVALID_HANDLE) FileClose(tickFile);
   if(runFile!=INVALID_HANDLE)
   {
      FileWrite(runFile,"ATC-RESEARCH/1.1",_Symbol,BrokerUtcOffsetMinutes,
                (long)OffsetValidFrom,(long)OffsetValidUntil,
                DoubleToString(SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_SIZE),_Digits),
                totalTicks,totalBars,totalEvents,failed?1:0,reason,ExportResearchTicks?1:0,
                TerminalInfoInteger(TERMINAL_BUILD));
      FileClose(runFile);
   }
   if(barFile!=INVALID_HANDLE) FileClose(barFile);
   if(eventFile!=INVALID_HANDLE) FileClose(eventFile);
   Print("ATC Research ended; reason ",reason,"; failed=",failed,". Exports are unfiltered observations, not trades.");
}
