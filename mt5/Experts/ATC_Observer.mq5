#property strict
#property version "0.10"
#property description "ATC Observer 0.1.0 | demo only | local diagnostics"

input long   ExpectedDemoLogin = 0;
input string ExpectedServer = "";
input string GoldSymbol = "XAUUSD";
input bool   WriteLocalSnapshot = false;
// Set only after checking the broker clock. 999 keeps time unverified.
input int    BrokerUtcOffsetMinutes = 999;

string output;
string last_error = "";

bool BoundDemo()
{
   return ExpectedDemoLogin > 0 && ExpectedServer != "" &&
          AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO &&
          AccountInfoInteger(ACCOUNT_LOGIN) == ExpectedDemoLogin &&
          AccountInfoString(ACCOUNT_SERVER) == ExpectedServer && GoldSymbol == _Symbol;
}

bool ValidSymbol()
{
   const string allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-#";
   if(StringLen(GoldSymbol) < 1 || StringLen(GoldSymbol) > 64) return false;
   for(int i=0; i<StringLen(GoldSymbol); ++i)
      if(StringFind(allowed,StringSubstr(GoldSymbol,i,1)) < 0) return false;
   return SymbolInfoString(_Symbol,SYMBOL_CURRENCY_BASE) == "XAU" &&
          SymbolInfoString(_Symbol,SYMBOL_CURRENCY_PROFIT) == "USD";
}

string Stamp(datetime t)
{
   string s = TimeToString(t,TIME_DATE|TIME_SECONDS);
   StringReplace(s,".","-");
   StringReplace(s," ","T");
   return s;
}

void ReportError(string message)
{
   Comment("ATC Observer | STOPPED | ",message);
   if(last_error != message) Print("ATC Observer: ",message);
   last_error = message;
}

bool SaveSnapshot(const string json)
{
   string tmp = output + ".tmp";
   int f = FileOpen(tmp,FILE_WRITE|FILE_TXT|FILE_ANSI,0,CP_UTF8);
   if(f == INVALID_HANDLE) return false;
   uint written = FileWriteString(f,json);
   FileClose(f);
   if(written != (uint)StringLen(json)) return false; // ASCII-only contract
   return FileMove(tmp,0,output,FILE_REWRITE);
}

void OnTimer()
{
   if(!BoundDemo() || !ValidSymbol())
   {
      ReportError("Check demo account, server and gold symbol");
      return;
   }
   long digits = SymbolInfoInteger(_Symbol,SYMBOL_DIGITS);
   double point = SymbolInfoDouble(_Symbol,SYMBOL_POINT);
   if(digits < 0 || digits > 8 || !MathIsValidNumber(point) ||
      point <= 0 || MathAbs(point*MathPow(10,(int)digits)-1.0)>0.00000001)
   {
      ReportError("Invalid symbol precision");
      return;
   }
   int d = (int)digits;
   datetime now = TimeGMT();
   bool connected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   string json = "{\"version\":1,\"eaVersion\":\"0.1.0\",\"accountMode\":\"demo\"";
   json += ",\"observedAtUtc\":\""+Stamp(now)+"Z\",\"terminalConnected\":";
   json += (connected ? "true" : "false");
   json += ",\"symbol\":\""+_Symbol+"\",\"digits\":"+IntegerToString(d);
   json += ",\"point\":\""+DoubleToString(point,d)+"\"";
   string panel = "ATC Observer 0.1.0 | DEMO | LOCAL | "+_Symbol;
   panel += (connected ? "\nConnected | No valid quote" : "\nDisconnected");
   MqlTick tick = {};
   if(connected && SymbolInfoTick(_Symbol,tick) && tick.time_msc>0 &&
      MathIsValidNumber(tick.bid) && MathIsValidNumber(tick.ask) &&
      tick.bid>=point && tick.ask>=tick.bid)
   {
      string bid = DoubleToString(tick.bid,d);
      string ask = DoubleToString(tick.ask,d);
      string raw = Stamp((datetime)(tick.time_msc/1000))+
                   StringFormat(".%03d",(int)(tick.time_msc%1000));
      string offset = "null";
      string age = "time unverified";
      if(BrokerUtcOffsetMinutes!=999)
      {
         offset = IntegerToString(BrokerUtcOffsetMinutes);
         long seconds = (long)now - tick.time_msc/1000 + BrokerUtcOffsetMinutes*60;
         age = (seconds<0 ? "clock mismatch" : IntegerToString(seconds)+"s");
         if(seconds>15) age += " STALE";
      }
      json += ",\"tick\":{\"brokerTimeRaw\":\""+raw+"\",\"utcOffsetMinutes\":"+offset;
      json += ",\"bid\":\""+bid+"\",\"ask\":\""+ask+"\"}";
      panel = "ATC Observer 0.1.0 | DEMO | LOCAL | "+_Symbol+"\nConnected | Bid "+bid+" Ask "+ask;
      panel += "\nSpread "+IntegerToString((long)MathRound((tick.ask-tick.bid)/point))+
               " points | Age "+age+"\nBroker "+raw;
   }
   json += "}";
   if(!BoundDemo()) { ReportError("Account changed"); return; }
   if(WriteLocalSnapshot && !SaveSnapshot(json))
   {
      ReportError("Snapshot write failed. Previous file may be stale.");
      return;
   }
   last_error = "";
   Comment(panel,WriteLocalSnapshot ? "\nSaved "+output : "\nFile export off",
           "\nObserved ",Stamp(now),"Z");
}

int OnInit()
{
   if(!BoundDemo() || !ValidSymbol() ||
      (BrokerUtcOffsetMinutes!=999 && (BrokerUtcOffsetMinutes < -720 || BrokerUtcOffsetMinutes > 840)))
   {
      Print("ATC Observer: verify demo binding, XAU/USD symbol and offset");
      return INIT_PARAMETERS_INCORRECT;
   }
   output = "ATC-Observer-"+IntegerToString(ChartID())+".json";
   if(!EventSetTimer(3)) return INIT_FAILED;
   OnTimer();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}
