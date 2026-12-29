// Synthetic single-position lifecycle. Integer ticks and volume steps only.
// Never accepts real broker tickets or submits/modifies orders.
#ifndef ATC_SHADOW_LIFECYCLE
#define ATC_SHADOW_LIFECYCLE
enum LifeState { LIFE_IDLE, LIFE_PLANNED, LIFE_OPEN, LIFE_EXIT_DUE, LIFE_CLOSED, LIFE_HALTED };
enum LifeReason { LIFE_NONE, LIFE_INVALID, LIFE_SEQUENCE, LIFE_REJECTED, LIFE_MISMATCH, LIFE_UNSAFE, LIFE_STOP, LIFE_TARGET };
struct LifeBook
{
   LifeState state;
   LifeReason reason;
   long seq,entry,stop,target,units;
};
struct LifeReport
{
   long count,entry,stop,target,units;
};
void LifeInit(LifeBook &b)
{
   b.state=LIFE_IDLE; b.reason=LIFE_NONE;
   b.seq=0; b.entry=0; b.stop=0; b.target=0; b.units=0;
}
bool LifeHalt(LifeBook &b,LifeReason reason)
{
   if(b.state!=LIFE_HALTED) { b.state=LIFE_HALTED; b.reason=reason; }
   return false;
}
bool LifeNext(LifeBook &b,long seq,bool safe)
{
   if(b.state==LIFE_HALTED) return false;
   if(!safe) return LifeHalt(b,LIFE_UNSAFE);
   // Bound sequence before addition; duplicates or gaps require review, never replay.
   if(seq<=0 || seq>1000000000 || seq!=b.seq+1) return LifeHalt(b,LIFE_SEQUENCE);
   b.seq=seq;
   return true;
}
bool LifeFlat(LifeReport &r)
{
   return r.count==0 && r.entry==0 && r.stop==0 && r.target==0 && r.units==0;
}
bool LifeMatches(LifeBook &b,LifeReport &r)
{
   return r.count==1 && r.entry==b.entry && r.stop==b.stop && r.target==b.target && r.units==b.units;
}
bool LifePrice(long ticks) { return ticks>0 && ticks<=1000000000000; }
bool LifePlan(LifeBook &b,long seq,bool safe,long bid,long ask,long stop,long target,long units,long distance,LifeReport &r)
{
   if(!LifeNext(b,seq,safe)) return false;
   if(b.state!=LIFE_IDLE || !LifeFlat(r)) return LifeHalt(b,LIFE_MISMATCH);
   // Long only. Require both protective levels and the stricter supplied minimum distance.
   if(!LifePrice(bid)||!LifePrice(ask)||!LifePrice(stop)||!LifePrice(target)||
      ask<bid||stop>=bid||target<=ask||distance<0||bid-stop<distance||target-bid<distance||
      units<=0||units>1000000000) return LifeHalt(b,LIFE_INVALID);
   b.entry=ask; b.stop=stop; b.target=target; b.units=units; b.state=LIFE_PLANNED;
   return true;
}
bool LifeAcknowledge(LifeBook &b,long seq,bool safe,bool accepted,LifeReport &r)
{
   if(!LifeNext(b,seq,safe)) return false;
   if(b.state!=LIFE_PLANNED) return LifeHalt(b,LIFE_MISMATCH);
   if(!accepted) return LifeHalt(b,LIFE_REJECTED);
   // Missing SL/TP, partial fill, wrong volume or extra position: no repair or retries.
   if(!LifeMatches(b,r)) return LifeHalt(b,LIFE_MISMATCH);
   b.state=LIFE_OPEN;
   return true;
}
bool LifeQuote(LifeBook &b,long seq,bool safe,long bid,long ask,LifeReport &r)
{
   if(!LifeNext(b,seq,safe)) return false;
   if(b.state!=LIFE_OPEN||!LifeMatches(b,r)) return LifeHalt(b,LIFE_MISMATCH);
   if(!LifePrice(bid)||!LifePrice(ask)||ask<bid) return LifeHalt(b,LIFE_INVALID);
   // Crossing a level records an observed trigger only. No assumed execution price or P/L.
   if(bid<=b.stop) { b.state=LIFE_EXIT_DUE; b.reason=LIFE_STOP; }
   else if(bid>=b.target) { b.state=LIFE_EXIT_DUE; b.reason=LIFE_TARGET; }
   return true;
}
bool LifeClose(LifeBook &b,long seq,bool safe,bool accepted,LifeReport &r)
{
   if(!LifeNext(b,seq,safe)) return false;
   if(b.state!=LIFE_EXIT_DUE) return LifeHalt(b,LIFE_MISMATCH);
   if(!accepted) return LifeHalt(b,LIFE_REJECTED);
   if(!LifeFlat(r)) return LifeHalt(b,LIFE_MISMATCH);
   b.state=LIFE_CLOSED;
   return true;
}
#endif
