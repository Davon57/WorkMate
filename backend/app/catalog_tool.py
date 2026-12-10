import sys

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations


def main():
    endpoint, token = sys.argv[1:3]
    server = FastMCP("WorkMate 接口目录")

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, destructiveHint=False))
    async def find_interface(id: str = "", method: str = "", version: str = "") -> dict:
        """在当前判断依赖接口字段、协议、版本或行为时，按编号或实际调用方法和版本核对契约。"""
        async with httpx.AsyncClient(timeout=35, trust_env=False) as client:
            response = await client.post(endpoint, headers={"Authorization": f"Bearer {token}"},
                                         json={"id": id, "method": method, "version": version})
            response.raise_for_status()
            return response.json()

    server.run(transport="stdio")


if __name__ == "__main__":
    main()

