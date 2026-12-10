from uuid import UUID

from open_webui.config import VECTOR_DB
from open_webui.utils.optional_dependencies import format_optional_dependency_error


class UnavailableVectorDBClient:
    def __init__(self, error: str):
        self.error = error

    def __getattr__(self, name):
        def _missing(*args, **kwargs):
            raise RuntimeError(self.error)

        return _missing


def _optional_vector_db_error(backend: str, packages: list[str]) -> str:
    return format_optional_dependency_error(
        feature=f"Vector database backend `{backend}`",
        packages=packages,
        install_profiles=["vector-extra", "full"],
        details="Use `VECTOR_DB=chroma` for the default core profile.",
    )


def _build_vector_db_client():
    try:
        if VECTOR_DB == "milvus":
            from open_webui.retrieval.vector.dbs.milvus import MilvusClient

            return MilvusClient()
        if VECTOR_DB == "qdrant":
            from open_webui.retrieval.vector.dbs.qdrant import QdrantClient

            return QdrantClient()
        if VECTOR_DB == "opensearch":
            from open_webui.retrieval.vector.dbs.opensearch import OpenSearchClient

            return OpenSearchClient()
        if VECTOR_DB == "pgvector":
            from open_webui.retrieval.vector.dbs.pgvector import PgvectorClient

            return PgvectorClient()
        if VECTOR_DB == "elasticsearch":
            from open_webui.retrieval.vector.dbs.elasticsearch import (
                ElasticsearchClient,
            )

            return ElasticsearchClient()

        from open_webui.retrieval.vector.dbs.chroma import ChromaClient

        return ChromaClient()
    except ImportError as exc:
        packages_by_backend = {
            "milvus": ["pymilvus"],
            "qdrant": ["qdrant-client"],
            "opensearch": ["opensearch-py"],
            "pgvector": ["pgvector"],
            "elasticsearch": ["elasticsearch"],
        }
        if VECTOR_DB in packages_by_backend:
            return UnavailableVectorDBClient(
                _optional_vector_db_error(VECTOR_DB, packages_by_backend[VECTOR_DB])
            )
        raise exc


def _resolve_collection(name):
    # Knowledge IDs are canonical UUIDs; other collection names (file-*, web-*,
    # staged ks_*) never need a database lookup.
    try:
        if str(UUID(name)) != name:
            return name
    except (ValueError, TypeError, AttributeError):
        return name
    from open_webui.models.knowledge import Knowledges

    return Knowledges.active_index(name)


class KnowledgeVectorClient:
    """Existing callers can keep using stable knowledge IDs after a directory sync."""

    def __init__(self, raw):
        self.raw = raw

    def insert_for_readback(self, collection_name, items):
        # Most adapters already make an acknowledged write queryable. Only
        # adapters with different visibility guarantees need a special write.
        write = getattr(self.raw, "insert_for_readback", self.raw.insert)
        return write(_resolve_collection(collection_name), items=items)

    def __getattr__(self, method):
        target = getattr(self.raw, method)
        if method not in {
            "has_collection",
            "delete_collection",
            "search",
            "query",
            "get",
            "insert",
            "upsert",
            "delete",
        }:
            return target

        def call(collection_name, *args, **kwargs):
            physical = _resolve_collection(collection_name)
            reading = method in {"has_collection", "search", "query", "get"}
            try:
                result = target(physical, *args, **kwargs)
            except Exception:
                if reading:
                    current = _resolve_collection(collection_name)
                    if current != physical:
                        return target(current, *args, **kwargs)
                raise
            # An in-flight reader may have resolved the old pointer just before
            # it was retired. Retry a miss only if a different generation is live.
            if reading and (
                not result or (hasattr(result, "ids") and not any(result.ids or []))
            ):
                current = _resolve_collection(collection_name)
                if current != physical:
                    return target(current, *args, **kwargs)
            return result

        return call


VECTOR_DB_CLIENT = KnowledgeVectorClient(_build_vector_db_client())
