import { LayerExtension } from '@deck.gl/core'

export interface LabelDepthOrderExtensionProps {
  getLabelDepthOrder?: (arg0_object: any, arg1_info: { index: number }) => number
}

let default_props = {
  getLabelDepthOrder: { type: 'accessor', value: 0 },
}

/**
 * Deck.gl LayerExtension assigning an explicit monotonic clip-space depth per label instance
 * so composite text sublayers (background, characters, underlines) composite cleanly per label
 * and higher-priority labels occlude lower-priority labels across all sublayers without bleeding.
 */
export class LabelDepthOrderExtension extends LayerExtension<LabelDepthOrderExtensionProps> {
  static defaultProps = default_props as any
  static extensionName = 'LabelDepthOrderExtension'

  getShaders (): any {
    //Declare local instance variables
    let shader_hooks = {
      inject: {
        'vs:#decl': `
          in float instanceLabelDepthOrder;
        `,
        'vs:DECKGL_FILTER_GL_POSITION': `
          if (position.w > 0.0 && instanceLabelDepthOrder < 0.0) {
            position.z = instanceLabelDepthOrder * position.w;
          }
        `,
      },
    }

    //Return statement
    return shader_hooks
  }

  initializeState (): void {
    //Declare local instance variables
    let attribute_manager = (this as any).getAttributeManager()

    //Guard clauses
    if (!attribute_manager)
      return

    //Function body
    attribute_manager.addInstanced({
      instanceLabelDepthOrder: {
        accessor: 'getLabelDepthOrder',
        defaultValue: 0,
        size: 1,
      },
    })
  }
}

export default LabelDepthOrderExtension
