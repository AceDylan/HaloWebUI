"""The in-process Chroma client lets go of indexes past CHROMA_MEMORY_LIMIT_BYTES."""

import chromadb
from chromadb import Settings


def test_chroma_accepts_the_lru_limit_and_still_answers(tmp_path):
    settings = Settings(
        anonymized_telemetry=False,
        allow_reset=True,
        chroma_segment_cache_policy="LRU",
        chroma_memory_limit_bytes=1,  # every new index evicts the previous one
    )
    client = chromadb.PersistentClient(path=str(tmp_path), settings=settings)
    for name in ("file-a", "file-b"):
        collection = client.get_or_create_collection(name)
        collection.add(ids=["1"], embeddings=[[0.1, 0.2, 0.3]], documents=[name])
    for name in ("file-a", "file-b", "file-a"):
        result = client.get_collection(name).query(query_embeddings=[[0.1, 0.2, 0.3]], n_results=1)
        assert result["documents"] == [[name]]


def test_the_limit_is_on_by_default():
    from open_webui import config

    assert config.CHROMA_MEMORY_LIMIT_BYTES == 512 * 1024 * 1024
