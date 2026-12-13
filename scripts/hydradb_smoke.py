import sys
import time
from neo4j import GraphDatabase

TOKEN = "local-development-token-32-bytes"
driver = GraphDatabase.driver("bolt://127.0.0.1:7687", auth=("neo4j", TOKEN))
driver.verify_connectivity()
with driver.session(database="default") as s:
    s.run(
        "UNWIND $rows AS row MERGE (n {id: row.id}) SET n:Person, n.name = row.name",
        rows=[{"id": 1, "name": "alice"}, {"id": 2, "name": "bob"}, {"id": 3, "name": "carol"}],
    ).consume()
    s.run(
        "UNWIND $rows AS row CREATE (a {id: row.src})-[:KNOWS]->(b {id: row.dst})",
        rows=[{"src": 1, "dst": 2}, {"src": 2, "dst": 3}],
    ).consume()
    t = time.perf_counter()
    reach = s.run("MATCH (a:Person {id: 1})-[:KNOWS*1..2]->(b) RETURN DISTINCT b.id AS id ORDER BY id").values()
    print("reach", reach, f"{(time.perf_counter() - t) * 1000:.1f} ms")
    rec = s.run(
        "CALL algo.SPpaths({sourceNode: 1, targetNode: 3, relTypes: ['KNOWS'], "
        "relDirection: 'outgoing', maxLen: 3, pathCount: 1}) YIELD path RETURN path"
    ).single()
    names = [n["name"] for n in rec["path"].nodes]
    print("path", names)
    sys.exit(0 if names == ["alice", "bob", "carol"] else 1)
