#property strict
#property description "ATC synthetic protection and reconciliation drills; no account interaction"
#include <ATC/Executor/ShadowLifecycleDrills.mqh>
void OnStart()
{
   int passed=LifeDrills();
   Print("ATC synthetic protection drills: ",passed,"/18; ",passed==18?"PASS":"FAIL","; no orders; no broker evidence");
}
