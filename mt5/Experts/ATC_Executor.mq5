#property strict
#property version "1.00"
#property description "ATC Executor 0.3.0: shadow-only demo safety and audit; no broker orders"
#include <ATC/Research/ATC001.mqh>
#include <ATC/Executor/ShadowGuard.mqh>

input bool EnableShadowObservation=false;
input bool LatchEmergencyLock=false;
input long ExpectedDemoLogin=0;
input string ExpectedServer="";
input string ExpectedSymbol="XAUUSD";
input string SessionTag="";
input int BrokerUtcOffsetMinutes=999;
input datetime OffsetValidFromUtc=0;
input datetime OffsetValidUntilUtc=0;
input int MaxQuoteAgeSeconds=5;
input int MaxSpreadTicks=50;

ResearchScan scanner;
datetime seen=0;
int journal=INVALID_HANDLE;
bool stopped=false;

bool BoundDemo()
{
   return AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO &&
          AccountInfoInteger(ACCOUNT_LOGIN)==ExpectedDemoLogin &&
          AccountInfoString(ACCOUNT_SERVER)==ExpectedServer;
}
bool ValidTag(string tag)
{
   if(StringLen(tag)<1 || StringLen(tag)>48) return false;
   for(int i=0;i<StringLen(tag);i++)
   {
      ushort c=StringGetCharacter(tag,i);
      if(!((c>=48 && c<=57)||(c>=65 && c<=90)||(c>=97 && c<=122)||c==45||c==95)) return false;
   }
   return true;
}
// Local-only account-number scope is deliberately conservative across server names.
// The marker is not uploaded and contains no trade instruction.
string LockName() { return "ATC-Shadow-Lock-"+IntegerToString(ExpectedDemoLogin); }
bool PersistSafetyLock()
{
   string name=LockName();
   bool globalOk=GlobalVariableSet(name,1.0)>0;
   GlobalVariablesFlush();
   bool fileOk=FileIsExist(name+".txt");
   if(!fileOk)
   {
      int h=FileOpen(name+".txt",FILE_WRITE|FILE_TXT|FILE_ANSI);
      if(h!=INVALID_HANDLE)
      {
         fileOk=FileWriteString(h,"ATC shadow lock: manual review required")>0;
         FileFlush(h); FileClose(h);
      }
   }
   if(!fileOk || !globalOk) Print("ATC Shadow lock persistence incomplete; do not reattach before review");
   return fileOk || globalOk;
}
void StopShadow(string reason)
{
   if(stopped) return;
   stopped=true;
   PersistSafetyLock();
   // Use the last known bar reference, not an unverified wall-clock timestamp.
   if(journal!=INVALID_HANDLE && seen>0)
   {
      if(FileWrite(journal,"ATC-SHADOW/1","halt","",(long)seen-BrokerUtcOffsetMinutes*60,"","","","","blocked","emergency halt",reason)==0)
         Print("ATC Shadow halt audit write failed; review journal manually");
      FileFlush(journal);
   }
   Print("ATC Shadow stopped: ",reason,"; no orders");
   Comment("ATC SHADOW | STOPPED | ",reason," | no orders");
   ExpertRemove();
}
int OnInit()
{
   if(MQLInfoInteger(MQL_TESTER) || !EnableShadowObservation || ExpectedDemoLogin<=0 ||
      StringLen(ExpectedServer)==0 || !BoundDemo() || _Symbol!=ExpectedSymbol || _Period!=PERIOD_M5 ||
      SymbolInfoInteger(_Symbol,SYMBOL_CHART_MODE)!=SYMBOL_CHART_MODE_BID ||
      !ValidTag(SessionTag) || MaxQuoteAgeSeconds<1 || MaxQuoteAgeSeconds>30 ||
      MaxSpreadTicks<1 || MaxSpreadTicks>1000 || BrokerUtcOffsetMinutes< -840 ||
      BrokerUtcOffsetMinutes>840 || BrokerUtcOffsetMinutes%5!=0 || OffsetValidFromUtc<=0 || OffsetValidUntilUtc<=OffsetValidFromUtc ||
      TimeGMT()<OffsetValidFromUtc || TimeGMT()>=OffsetValidUntilUtc)
   {
      Print("ATC Shadow requires explicit enablement, exact demo/account/symbol/M5 binding, bounded UTC evidence and unique tag");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(LatchEmergencyLock) PersistSafetyLock();
   if(!ShadowRestartAllowed(FileIsExist(LockName()+".txt"),GlobalVariableCheck(LockName()),LatchEmergencyLock))
   {
      Print("ATC Shadow persistent safety lock; manual review required; no orders");
      return INIT_FAILED;
   }
   string path="ATC-Shadow-"+SessionTag+".csv";
   if(FileIsExist(path))
   {
      Print("ATC Shadow refuses existing journal; use a fresh session tag after review");
      return INIT_FAILED;
   }
   journal=FileOpen(path,FILE_READ|FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   if(journal==INVALID_HANDLE || FileSize(journal)!=0 ||
      FileWrite(journal,"version","record","signal_id","utc_seconds","kind","context","rim","floor","status","local_gate","reason")==0)
      return INIT_FAILED;
   FileFlush(journal);
   // Never evaluate historical or current-on-attach setups.
   seen=iTime(_Symbol,PERIOD_M5,0);
   if(seen<=0 || !EventSetTimer(1)) return INIT_FAILED;
   Comment("ATC SHADOW | DEMO | waiting for next closed M5 bar | no orders");
   Print("ATC Shadow started; all actions blocked; no orders");
   return INIT_SUCCEEDED;
}
ShadowInput Sample(bool adjacent)
{
   ShadowInput s;
   s.enabled=EnableShadowObservation;
   s.demo=AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO;
   s.binding=AccountInfoInteger(ACCOUNT_LOGIN)==ExpectedDemoLogin && AccountInfoString(ACCOUNT_SERVER)==ExpectedServer;
   s.connected=TerminalInfoInteger(TERMINAL_CONNECTED)!=0;
   datetime utc=TimeGMT();
   s.clockVerified=utc>=OffsetValidFromUtc && utc<OffsetValidUntilUtc;
   MqlTick t;
   double size=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_SIZE);
   s.quoteValid=SymbolInfoTick(_Symbol,t) && MathIsValidNumber(t.bid) && MathIsValidNumber(t.ask) &&
      t.bid>0 && t.ask>=t.bid && MathIsValidNumber(size) && size>0 && t.time_msc>0;
   s.ageMs=s.quoteValid ? (long)utc*1000-(t.time_msc-(long)BrokerUtcOffsetMinutes*60000) : 0;
   s.maxAgeMs=(long)MaxQuoteAgeSeconds*1000;
   s.spreadTicks=s.quoteValid ? (t.ask-t.bid)/size : -1;
   s.spreadLimit=MaxSpreadTicks;
   s.exposurePresent=PositionsTotal()>0 || OrdersTotal()>0;
   s.historyAdjacent=adjacent;
   return s;
}
void OnTimer()
{
   if(stopped) return;
   if(!BoundDemo()) { StopShadow("demo/account binding changed"); return; }
   ShadowInput state=Sample(true);
   if(ShadowEmergency(state)) { StopShadow(ShadowEmergencyReason(state)); return; }
   Comment("ATC SHADOW | DEMO | ",ShadowReason(ShadowDecision(state))," | no orders");
}
void OnTick()
{
   if(stopped) return;
   if(!BoundDemo()) { StopShadow("demo/account binding changed"); return; }
   ShadowInput emergency=Sample(true);
   if(ShadowEmergency(emergency)) { StopShadow(ShadowEmergencyReason(emergency)); return; }
   datetime current=iTime(_Symbol,PERIOD_M5,0);
   if(current<=0 || current==seen) return;
   if(seen==0) { seen=current; return; }
   if(current<seen) { StopShadow("broker clock moved backward"); return; }
   bool adjacent=current==seen+300;
   seen=current;
   if(!adjacent)
   {
      if(FileWrite(journal,"ATC-SHADOW/1","gap","",(long)current-BrokerUtcOffsetMinutes*60,"","","","","blocked","history gap","no replay after missed bars")==0)
         StopShadow("journal write failed");
      else FileFlush(journal);
      return;
   }
   MqlRates rates[];
   ArraySetAsSeries(rates,false);
   if(CopyRates(_Symbol,PERIOD_M5,1,ATC_WINDOW,rates)!=ATC_WINDOW ||
      rates[ATC_WINDOW-1].time+300!=current)
   {
      if(FileWrite(journal,"ATC-SHADOW/1","gap","",(long)current-BrokerUtcOffsetMinutes*60,"","","","","blocked","history gap","closed history unavailable")==0)
         StopShadow("journal write failed");
      else FileFlush(journal);
      return;
   }
   bool historyOk=true;
   for(int i=0;i<ATC_WINDOW;i++)
   {
      if(i>0 && rates[i].time!=rates[i-1].time+300) historyOk=false;
      ResearchBar b;
      b.time=(long)rates[i].time-BrokerUtcOffsetMinutes*60;
      if(b.time<OffsetValidFromUtc || b.time+300>=OffsetValidUntilUtc) historyOk=false;
      b.open=rates[i].open; b.high=rates[i].high; b.low=rates[i].low; b.close=rates[i].close;
      if(!MathIsValidNumber(b.open)||!MathIsValidNumber(b.high)||!MathIsValidNumber(b.low)||!MathIsValidNumber(b.close)||
         b.low<=0 || b.high<b.low || b.open<b.low || b.open>b.high || b.close<b.low || b.close>b.high) historyOk=false;
      scanner.bars[i]=b;
   }
   if(!historyOk)
   {
      if(FileWrite(journal,"ATC-SHADOW/1","gap","",(long)current-BrokerUtcOffsetMinutes*60,"","","","","blocked","history gap","noncontiguous or invalid warmup")==0)
         StopShadow("journal write failed");
      else FileFlush(journal);
      return;
   }
   ShadowInput scanState=Sample(historyOk);
   if(FileWrite(journal,"ATC-SHADOW/1","scan","",(long)current-BrokerUtcOffsetMinutes*60,"","","","","blocked",
      ShadowReason(ShadowLocalGate(scanState)),ShadowReason(ShadowDecision(scanState)))==0)
   { StopShadow("journal write failed"); return; }
   FileFlush(journal);
   scanner.Scan(ATC_WINDOW);
   if(scanner.overflow) { StopShadow("detector capacity exceeded"); return; }
   for(int i=0;i<scanner.count;i++)
   {
      ResearchEvent e=scanner.events[i];
      if(e.reason!="setup" || (e.kind!="breakout" && e.kind!="retest")) continue;
      ShadowInput state=Sample(historyOk);
      string id="ATC-001/1.0.0:"+_Symbol+":"+e.kind+":"+IntegerToString(e.time)+":"+IntegerToString(e.origin);
      if(FileWrite(journal,"ATC-SHADOW/1","candidate",id,e.time,e.kind,e.context,
         DoubleToString(e.rim,_Digits),DoubleToString(e.floor,_Digits),"blocked",
         ShadowReason(ShadowLocalGate(state)),ShadowReason(ShadowDecision(state)))==0)
      { StopShadow("journal write failed"); return; }
      FileFlush(journal);
   }
}
void OnDeinit(const int reason)
{
   EventKillTimer();
   if(journal!=INVALID_HANDLE) FileClose(journal);
   Comment("");
   Print("ATC Shadow ended; no orders; reason ",reason);
}
