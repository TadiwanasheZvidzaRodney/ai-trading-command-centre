// Pure timer-driven protocol. No terminal I/O, credentials or trade functions.
bool AtcAllowed(string value,string alphabet)
{
   if(StringLen(value)==0) return false;
   for(int i=0;i<StringLen(value);i++)
      if(StringFind(alphabet,StringSubstr(value,i,1))<0) return false;
   return true;
}

bool AtcUuid(string value)
{
   if(StringLen(value)!=36) return false;
   for(int i=0;i<36;i++)
   {
      string c=StringSubstr(value,i,1);
      if(i==8 || i==13 || i==18 || i==23) { if(c!="-") return false; }
      else if(!AtcAllowed(c,"0123456789abcdef")) return false;
   }
   return true;
}

bool AtcSettings(string origin,string token)
{
   // Bare HTTPS DNS origin only. No userinfo, paths, ports or header delimiters.
   if(StringFind(origin,"https://")!=0 || StringLen(origin)>261) return false;
   string host=StringSubstr(origin,8);
   if(!AtcAllowed(host,"abcdefghijklmnopqrstuvwxyz0123456789.-") ||
      StringFind(host,".")<1 || StringFind(host,"..")>=0 ||
      StringSubstr(host,StringLen(host)-1)==".") return false;
   return StringLen(token)==80 && AtcUuid(StringSubstr(token,0,36)) &&
          StringSubstr(token,36,1)=="." &&
          AtcAllowed(StringSubstr(token,37),"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-");
}

// MT5 under Wine can return 1003 on a failed connection reuse, not an HTTP status.
// Normalize this transport failure so all delivery lanes use bounded retry logic.
int AtcHttpResult(int code) { return code==1003 ? -1 : code; }

class AtcDelivery
{
private:
   string nonce,stream,generation,frame,frameKey,delivered;
   long sequence,created,lastAck,due;
   int failures;
   bool paused;

   void Pause(string why)
   {
      paused=true;
      state=why;
      frame="";
   }

public:
   string state;
   void Start(string bootNonce)
   {
      nonce=bootNonce;
      stream=""; generation=""; frame=""; frameKey=""; delivered="";
      sequence=0; created=0; lastAck=0; due=0; failures=0; paused=false;
      state="Opening stream";
   }

   bool HistoryReady() { return !paused && stream!="" && frame=="" && lastAck>0; }
   string StreamId() { return stream; }
   string Generation() { return generation; }

   string Path()
   {
      return stream=="" ? "/api/v1/mt5/streams" : "/api/v1/mt5/snapshots";
   }

   // A lost response must retry the identical bytes. Retire old frames
   // ahead of the API's 30s clock window, never reusing their sequence.
   string Next(long now,string observation,string key)
   {
      if(paused || now<due) return "";
      if(stream=="") return "{\"nonce\":\""+nonce+"\"}";
      if(frame!="" && now-created<20000 && StringSubstr(frameKey,0,1)==StringSubstr(key,0,1))
         return frame;
      frame="";
      if(key==delivered && now-lastAck<15000) return "";
      sequence++;
      created=now;
      frameKey=key;
      frame=StringSubstr(observation,0,StringLen(observation)-1)+
            ",\"streamId\":\""+stream+"\",\"generation\":"+generation+
            ",\"sequence\":"+IntegerToString(sequence)+"}";
      return frame;
   }

   void Result(long now,int code,string body,int retrySeconds,int jitter)
   {
      if(code==200)
      {
         if(stream=="")
         {
            string id=StringSubstr(body,12,36);
            string gen=StringSubstr(body,49);
            if(!AtcUuid(id) || StringLen(gen)>15 || !AtcAllowed(gen,"0123456789") ||
               StringSubstr(gen,0,1)=="0" || body!="ATC1 STREAM "+id+" "+gen)
            {
               Pause("Invalid stream receipt"); return;
            }
            stream=id;
            generation=gen;
            state="Stream ready";
         }
         else
         {
            if(frame=="" || body!="ATC1 ACK "+stream+" "+generation+" "+IntegerToString(sequence))
            {
               Pause("Invalid snapshot receipt"); return;
            }
            lastAck=now;
            delivered=frameKey;
            frame="";
            state="Acknowledged #"+IntegerToString(sequence);
         }
         failures=0;
         due=0;
         return;
      }
      if(code==401 || code==403) { Pause("Check device credential and symbol"); return; }
      if(code==409 && stream=="")
      {
         due=now+61000;
         state="Stream busy | retry in 61s";
         return;
      }
      if(code==-1 || code==408 || code==429 || (code>=500 && code<600))
      {
         int seconds=3;
         for(int i=0;i<failures;i++) seconds*=2;
         if(failures<5) failures++;
         if(seconds>60) seconds=60;
         if(retrySeconds>seconds) seconds=retrySeconds;
         due=now+(long)seconds*1000+jitter;
         state="Retry after "+IntegerToString(seconds)+"s | HTTP "+IntegerToString(code);
         return;
      }
      Pause("Delivery paused | HTTP "+IntegerToString(code));
   }
};
