"""Layer-tree validation and export views; element geometry stays canvas-absolute."""
from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, StrictBool, model_validator

MAX_DEPTH = 32


class LayerNodeModel(BaseModel):
    id: str = Field(min_length=1)
    kind: Literal["element", "group"]
    visible: StrictBool = True
    locked: StrictBool = False
    name: str = ""
    children: list[LayerNodeModel] = Field(default_factory=list)

    @model_validator(mode="after")
    def leaf_has_no_children(self):
        if self.kind == "element" and self.children:
            raise ValueError("Element layers cannot contain children")
        return self


def normalize_layers(elements, layers):
    """Only legacy scenes synthesize a tree; explicit malformed trees fail atomically."""
    if layers is None:
        return [LayerNodeModel(id=e.id, kind="element") for e in sorted(elements, key=lambda e: e.zIndex)]
    element_ids = {e.id for e in elements}
    if len(element_ids) != len(elements):
        raise ValueError("Duplicate element id")
    seen, leaves = set(), set()

    def visit(nodes, depth):
        if depth > MAX_DEPTH:
            raise ValueError("Layer nesting is too deep")
        for node in nodes:
            if node.id in seen:
                raise ValueError(f"Duplicate layer id: {node.id}")
            seen.add(node.id)
            if node.kind == "group":
                if node.id in element_ids:
                    raise ValueError(f"Group/element id collision: {node.id}")
                visit(node.children, depth + 1)
            else:
                if node.id not in element_ids:
                    raise ValueError(f"Layer references missing element: {node.id}")
                leaves.add(node.id)

    visit(layers, 0)
    if leaves != element_ids:
        raise ValueError("Every element must appear exactly once in layers")
    return layers


def walk_layers(layers, parent=None, visible=True, locked=False):
    for node in layers:
        own_visible = visible and node.get("visible", True)
        own_locked = locked or node.get("locked", False)
        yield node, parent, own_visible, own_locked
        if node["kind"] == "group":
            yield from walk_layers(node.get("children", []), node["id"], own_visible, own_locked)


def layer_ids(layers):
    return [value for node in layers for value in ([node.id] if node.kind == "element" else layer_ids(node.children))]


def has_groups(scene):
    return any(node["kind"] == "group" for node, _, _, _ in walk_layers(scene.get("layers") or []))


def export_layers(scene):
    layers = scene.get("layers")
    if layers is not None:
        if not has_groups(scene):
            backgrounds = {e["id"] for e in scene["elements"] if e.get("isBackground")}
            return sorted(layers, key=lambda node: node["id"] not in backgrounds)
        return layers
    return [{"id": e["id"], "kind": "element", "visible": True, "locked": False}
            for e in sorted(scene["elements"], key=lambda e: (not e.get("isBackground", False), e.get("zIndex", 0)))]


def visible_ids(layers):
    return {node["id"] for node, _, visible, _ in walk_layers(layers) if node["kind"] == "element" and visible}
