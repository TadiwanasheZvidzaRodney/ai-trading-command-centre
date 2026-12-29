// Shared deterministic drills; run by native CI and by the standalone MT5 script.
#ifndef ATC_SHADOW_LIFECYCLE_DRILLS
#define ATC_SHADOW_LIFECYCLE_DRILLS
#include "ShadowLifecycle.mqh"
bool LifeStart(LifeBook &b)
{
   LifeInit(b);
   LifeReport flat; flat.count=0; flat.entry=0; flat.stop=0; flat.target=0; flat.units=0;
   return LifePlan(b,1,true,1000,1002,990,1020,2,5,flat);
}
int LifeDrills()
{
   LifeBook b;
   LifeReport flat; flat.count=0; flat.entry=0; flat.stop=0; flat.target=0; flat.units=0;
   LifeReport exact; exact.count=1; exact.entry=1002; exact.stop=990; exact.target=1020; exact.units=2;
   LifeReport wrong;
   int n=0;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||!LifeQuote(b,3,true,1005,1007,exact)||b.state!=LIFE_OPEN||
      !LifeQuote(b,4,true,1020,1022,exact)||b.reason!=LIFE_TARGET||!LifeClose(b,5,true,true,flat)||b.state!=LIFE_CLOSED) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||!LifeQuote(b,3,true,980,982,exact)||b.reason!=LIFE_STOP||
      !LifeClose(b,4,true,true,flat)||b.state!=LIFE_CLOSED) return n;
   n++;
   LifeInit(b);
   if(LifePlan(b,1,true,1000,1002,999,1020,2,5,flat)||b.reason!=LIFE_INVALID) return n;
   n++;
   if(!LifeStart(b)||LifeAcknowledge(b,2,true,false,flat)||b.reason!=LIFE_REJECTED) return n;
   n++;
   wrong=exact; wrong.stop=0;
   if(!LifeStart(b)||LifeAcknowledge(b,2,true,true,wrong)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   wrong=exact; wrong.target=0;
   if(!LifeStart(b)||LifeAcknowledge(b,2,true,true,wrong)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   wrong=exact; wrong.units=1;
   if(!LifeStart(b)||LifeAcknowledge(b,2,true,true,wrong)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   wrong=exact; wrong.count=2;
   if(!LifeStart(b)||LifeAcknowledge(b,2,true,true,wrong)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||LifeAcknowledge(b,2,true,true,exact)||b.reason!=LIFE_SEQUENCE) return n;
   n++;
   if(!LifeStart(b)||LifeAcknowledge(b,3,true,true,exact)||b.reason!=LIFE_SEQUENCE) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||LifeQuote(b,3,false,1000,1002,exact)||b.reason!=LIFE_UNSAFE||
      LifeQuote(b,4,true,1000,1002,exact)||b.reason!=LIFE_UNSAFE) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||LifeQuote(b,3,true,1000,1002,flat)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||!LifeQuote(b,3,true,985,987,exact)||
      LifeClose(b,4,true,true,exact)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||!LifeQuote(b,3,true,985,987,exact)||
      LifeClose(b,4,true,false,flat)||b.reason!=LIFE_REJECTED) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||LifeClose(b,3,true,true,flat)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   LifeInit(b);
   if(LifePlan(b,1,true,1000,1002,990,1020,2,5,exact)||b.reason!=LIFE_MISMATCH) return n;
   n++;
   LifeInit(b);
   if(LifePlan(b,1,true,1000,1002,990,1002,2,5,flat)||b.reason!=LIFE_INVALID) return n;
   n++;
   if(!LifeStart(b)||!LifeAcknowledge(b,2,true,true,exact)||LifeQuote(b,3,true,1002,1000,exact)||b.reason!=LIFE_INVALID) return n;
   n++;
   return n;
}
#endif
