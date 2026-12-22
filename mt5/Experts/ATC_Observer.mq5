#property strict
#property version "0.30"
#property description "ATC Observer 0.3.0 | demo only | optional HTTPS"

input long   ExpectedDemoLogin = 0;
input string ExpectedServer = "";
input string GoldSymbol = "XAUUSD";
input bool   WriteLocalSnapshot = false;
// Set only after checking the broker clock. 999 keeps time unverified.
input int    BrokerUtcOffsetMinutes = 999;

#include <ATC\Observer\Delivery.mqh>

input bool EnableUpload = false;
AtcDelivery delivery;
string apiOrigin,deviceToken;

bool StartUpload()
{
   if(MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION)) return false;
   int f=FileOpen("ATC-Observer.cfg",FILE_READ|FILE_TXT|FILE_ANSI,0,CP_UTF8);
   if(f==INVALID_HANDLE) return false;
   if(FileSize(f)>512) { FileClose(f); return false; }
   apiOrigin=FileReadString(f);
   deviceToken=FileReadString(f);
   FileClose(f);
   if(!AtcSettings(apiOrigin,deviceToken)) return false;
   // Per-launch idempotency key, never used for authentication.
   string nonce="boot-"+IntegerToString((long)TimeGMT())+"-"+
                IntegerToString((long)GetTickCount64())+"-"+IntegerToString(ChartID())+
                "-"+IntegerToString((long)GetMicrosecondCount());
   delivery.Start(nonce);
   return true;
}

int RetryDelay(string headers)
{
   StringToLower(headers);
   int pos=StringFind("\n"+headers,"\nretry-after:");
   if(pos<0) return 0;
   string value=StringSubstr(headers,pos+12);
   int end=StringFind(value,"\n");
   if(end>=0) value=StringSubstr(value,0,end);
   StringTrimLeft(value);
   StringTrimRight(value);
   if(!AtcAllowed(value,"0123456789") || StringLen(value)>8) return 60;
   return (int)StringToInteger(value);
}

void Upload(string observation,string key)
{
   string payload=delivery.Next((long)GetTickCount64(),observation,key);
   if(payload=="" || !BoundDemo()) return;
   char data[],response[];
   int count=StringToCharArray(payload,data,0,WHOLE_ARRAY,CP_UTF8);
   if(count<2 || ArrayResize(data,count-1)!=count-1) return;
   string headers="Content-Type: application/json\r\nX-ATC-Receipt: v1\r\n";
   headers+="Authorization: Bearer "+deviceToken+"\r\n";
   string returned;
   ResetLastError();
   int code=WebRequest("POST",apiOrigin+delivery.Path(),headers,1500,data,response,returned);
   int localError=GetLastError();
   string receipt="";
   if(code==200 && ArraySize(response)>0 && ArraySize(response)<=128)
   {
      receipt=CharArrayToString(response,0,ArraySize(response),CP_UTF8);
      if(StringLen(receipt)!=ArraySize(response)) receipt="";
   }
   delivery.Result((long)GetTickCount64(),code,receipt,RetryDelay(returned),
                   (int)(GetMicrosecondCount()%501));
   if(code==-1) delivery.state+=" | MT5 "+IntegerToString(localError);
}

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

// Never substitute reference instrument defaults for missing broker values.
bool BrokerDecimal(ENUM_SYMBOL_INFO_DOUBLE property,int precision,string &value)
{
   double raw=0.0;
   if(!SymbolInfoDouble(_Symbol,property,raw) || !MathIsValidNumber(raw) || raw<=0.0 || raw>=1e12)
      return false;
   value=DoubleToString(raw,precision);
   return StringToDouble(value)>0.0;
}

bool CurrencyCode(string code)
{
   return StringLen(code)>=3 && StringLen(code)<=12 &&
          AtcAllowed(code,"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
}

string BrokerFields()
{
   string contract,tickSize,loss,profit,minimum,maximum,step;
   string account=AccountInfoString(ACCOUNT_CURRENCY);
   string marginCurrency=SymbolInfoString(_Symbol,SYMBOL_CURRENCY_MARGIN);
   long stops=0,freeze=0;
   if(!CurrencyCode(account) || !CurrencyCode(marginCurrency) ||
      !BrokerDecimal(SYMBOL_TRADE_CONTRACT_SIZE,8,contract) ||
      !BrokerDecimal(SYMBOL_TRADE_TICK_SIZE,8,tickSize) ||
      !BrokerDecimal(SYMBOL_TRADE_TICK_VALUE_LOSS,12,loss) ||
      !BrokerDecimal(SYMBOL_TRADE_TICK_VALUE_PROFIT,12,profit) ||
      !BrokerDecimal(SYMBOL_VOLUME_MIN,8,minimum) ||
      !BrokerDecimal(SYMBOL_VOLUME_MAX,8,maximum) ||
      !BrokerDecimal(SYMBOL_VOLUME_STEP,8,step) ||
      !SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL,stops) || stops<0 ||
      !SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL,freeze) || freeze<0)
      return "";

   // ValidSymbol already checks the chart's XAU base and USD profit currencies.
   string data=",\"broker\":{\"baseCurrency\":\"XAU\",\"profitCurrency\":\"USD\"";
   data+=",\"accountCurrency\":\""+account+"\",\"marginCurrency\":\""+marginCurrency+"\"";
   data+=",\"contractSize\":\""+contract+"\",\"tickSize\":\""+tickSize+"\"";
   data+=",\"tickValueLoss\":\""+loss+"\",\"tickValueProfit\":\""+profit+"\"";
   data+=",\"volumeMin\":\""+minimum+"\",\"volumeMax\":\""+maximum+"\"";
   data+=",\"volumeStep\":\""+step+"\",\"stopsLevel\":"+IntegerToString(stops);
   return data+",\"freezeLevel\":"+IntegerToString(freeze)+"}";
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
   string json = "{\"version\":1,\"eaVersion\":\"0.3.0\",\"accountMode\":\"demo\"";
   json += ",\"observedAtUtc\":\""+Stamp(now)+"Z\",\"terminalConnected\":";
   json += (connected ? "true" : "false");
   json += ",\"symbol\":\""+_Symbol+"\",\"digits\":"+IntegerToString(d);
   json += ",\"point\":\""+DoubleToString(point,d)+"\"";
   string key = connected ? "1" : "0";
   string panel = "ATC Observer 0.3.0 | DEMO | "+_Symbol;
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
      string specs=BrokerFields();
      json+=specs;
      key+="|"+raw+"|"+bid+"|"+ask+"|"+specs;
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
      panel = "ATC Observer 0.3.0 | DEMO | "+_Symbol+"\nConnected | Bid "+bid+" Ask "+ask;
      panel += "\nSpread "+IntegerToString((long)MathRound((tick.ask-tick.bid)/point))+
               " points | Age "+age+"\nBroker "+raw;
      if(specs=="") panel+="\nBroker specifications unavailable";
   }
   json += "}";
   if(!BoundDemo()) { ReportError("Account changed"); return; }
   if(EnableUpload) Upload(json,key);
   if(WriteLocalSnapshot && !SaveSnapshot(json))
   {
      ReportError("Snapshot write failed. Previous file may be stale.");
      return;
   }
   last_error = "";
   Comment(panel,"\n",EnableUpload ? delivery.state : "Upload disabled",
           WriteLocalSnapshot ? "\nSaved "+output : "\nFile export off",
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
   if(EnableUpload && !StartUpload())
   {
      Print("ATC Observer: check terminal-local configuration and execution mode");
      return INIT_FAILED;
   }
   output = "ATC-Observer-"+IntegerToString(ChartID())+".json";
   if(!EventSetTimer(3)) return INIT_FAILED;
   OnTimer();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   deviceToken="";
   Comment("");
}
